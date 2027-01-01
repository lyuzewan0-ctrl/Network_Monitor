import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import https from 'node:https';
import {fork} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {config, kernelBuild} from '../network-monitor.config.cjs';
import {diagnose} from '../doctor.mjs';
import {proxyAgent} from '../shared/download.mjs';
import {verifyKernel} from '../mihomo-kuma/kernel-policy.mjs';
import {readProbeKernel} from '../mihomo-kuma/probe-choice.mjs';

const runtime = path.resolve('mihomo-kuma/runtime');
const chainFlag = path.join(runtime, 'portable-chain.enabled');
const workers = new Set();
const abort = new AbortController();
let stopping = false;
let stage = 'CONFIG';
const say = line => { if (!stopping) console.log(line); };

function shutdown(failure) {
  if (stopping) return;
  if (failure) { say('ERROR ' + failure); process.exitCode = 1; }
  stopping = true;
  abort.abort();
  input.close();
  process.stdin.destroy();
  for (const child of workers) if (child.connected) child.disconnect();
}
const input = createInterface({input:process.stdin});
input.once('close', () => shutdown());
process.stdout.on('error', () => shutdown());
process.once('SIGINT', () => shutdown());
process.once('SIGTERM', () => shutdown());

async function available(port) {
  const server = net.createServer();
  await new Promise((resolve,reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}
async function exists(file) {
  try { await fs.access(file); return true; }
  catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

async function fetchAsset(url, signal, redirects = 0) {
  if (redirects > 4 || url.protocol !== 'https:' ||
      !['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.host))
    throw Error('ORIGIN');
  const agent = await proxyAgent(url);
  try {
    const response = await new Promise((resolve,reject) => {
      https.get(url, {agent, signal, headers:{'User-Agent':'Network-Monitor-Portable'}}, resolve)
        .on('error',reject);
    });
    if ([301,302,303,307,308].includes(response.statusCode)) {
      response.destroy();
      return fetchAsset(new URL(response.headers.location,url),signal,redirects+1);
    }
    if (response.statusCode !== 200) { response.destroy(); throw Error('HTTP'); }
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      if ((size += chunk.length) > 64*1024*1024) throw Error('SIZE');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally { agent?.destroy(); }
}

async function bootstrap() {
  const file = kernelBuild('concord').file;
  const dest = path.join(runtime,'kernel',file);
  if (await readProbeKernel(path.dirname(runtime)) !== 'concord' ||
      config.installation.probeConcordExecutable || await exists(dest)) return;
  stage = 'DOWNLOAD';
  say(stage);
  const url = new URL('https://github.com/concord-net/concord/releases/download/v0.1.0%2B3/' + file);
  const bytes = await fetchAsset(url, AbortSignal.any([abort.signal,AbortSignal.timeout(180000)]));
  const temp = dest + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp,bytes,{flag:'wx'});
    if (!await verifyKernel(temp,'concord')) throw Error('DIGEST');
    await fs.copyFile(temp,dest,fs.constants.COPYFILE_EXCL);
  } finally { await fs.rm(temp,{force:true}); }
}

// Wait for each service's own readiness event, never a response from an
// unrelated instance on the same port. No child output is written to disk.
function start(name, event, code, folder = 'mihomo-kuma') {
  abort.signal.throwIfAborted();
  stage = code;
  say(code);
  const child = fork('./'+folder+'/'+name+'.mjs',[],{
    windowsHide:true, execArgv:['--require','./portable/control.cjs'],
    stdio:['ignore','pipe','ignore','ipc']
  });
  workers.add(child);
  return new Promise((resolve,reject) => {
    const timer = setTimeout(()=>reject(Error('TIMEOUT')),180000);
    const lines = createInterface({input:child.stdout});
    lines.on('line', line => {
      let item;
      try { item = JSON.parse(line); } catch { return; }
      if (item.event === event) { clearTimeout(timer); resolve(child); }
    });
    child.once('error', () => { clearTimeout(timer); reject(Error('PROCESS')); shutdown(code); });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(Error('EXIT'));
      if (workers.delete(child)) shutdown(code);
    });
  });
}

async function run() {
  stage = 'PORT';
  for (const p of Object.values(config.ports)) await available(p);
  stage = 'FOLDER';
  await fs.mkdir(path.join(runtime,'kernel'),{recursive:true});
  await bootstrap();
  abort.signal.throwIfAborted();
  stage = 'CHECK';
  say(stage);
  const checks = await diagnose();
  const missing = checks.missing.collectors;
  if (missing.length) {
    stage = missing.includes('interface') ? 'NETWORK' : missing.includes('vault') ? 'VAULT' :
      missing.includes('concord') || missing.includes('mihomo') ? 'KERNEL' : 'CHECK';
    throw Error(stage);
  }
  await start('subscription-service','subscriptions_started','SUBSCRIPTIONS');
  await start('service','started','ORDINARY');
  await start('stability-server','listening','WEB');
  const base = 'http://127.0.0.1:' + config.ports.web;
  for (const page of ['/','/subscriptions','/chain','/node_modules/i18next/dist/esm/i18next.js']) {
    const res = await fetch(base+page,{signal:AbortSignal.timeout(10000),redirect:'error'});
    if (!res.ok || !(await res.text()).length) throw Error('HTTP');
  }
  if (process.argv.includes('--desktop')) {
    await start('proxy-sync','connectivity_started','CONNECTIVITY','proxy-sync');
  }
  let chain;
  const enable = () => start('chain-service','chain_started','CHAIN');
  if (await exists(chainFlag)) chain = await enable();
  const ready = () => say('READY ' + config.ports.web + (chain ? ' 1' : ' 0'));
  let busy = false;
  async function toggle() {
    if (busy || stopping) return;
    busy = true;
    stage = 'CHAIN';
    if (chain) say(stage);
    if (!chain) {
      chain = await enable();
      await fs.writeFile(chainFlag,'1');
    } else {
      await fs.unlink(chainFlag);
      workers.delete(chain);
      const done = new Promise(resolve => chain.once('exit',resolve));
      if (chain.connected) chain.disconnect();
      if (chain.exitCode === null) await done;
      chain = null;
    }
    busy = false;
    ready();
  }
  input.on('line', line => { if (line === 'chain') toggle().catch(()=>shutdown('CHAIN')); });
  ready();
}
run().catch(()=>shutdown(stage));
