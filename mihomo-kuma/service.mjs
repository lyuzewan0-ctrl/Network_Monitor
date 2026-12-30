import {MonitorRecovery} from './monitor-recovery.mjs';
import {normalizeMonitorPriority} from '../platform/windows/priority.mjs';
import {ProbeCoordinator} from './probe-coordinator.mjs';
import {roundHealth,collectionHealth} from './collection-health.mjs';
import {acquireServiceLock} from '../platform/lock.mjs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { PERIOD, digest, fail, safeError, selectNodes, mapLimit, probe } from './core.mjs';
import { discover, loadStatus, saveStatus, ROOT } from './local.mjs';
import { randomUUID } from 'node:crypto';
import { StabilityStore } from './stability-store.mjs';
import { Rotation } from './rotation.mjs';
import { classify, VALID_TYPES } from './stability-store.mjs';
import {UnifiedCatalog as SourceCatalog} from './unified-catalog.mjs';
import {GeoDatabase} from './geo-database.mjs';
import {Geolocation} from './geolocation.mjs';
import {loadToken} from './geo-transport.mjs';
import {openMultiSession} from './multi-geo.mjs';
import {confirmProbeInterface} from './probe-interface.mjs';
import {PROBE_KERNEL} from './kernel-policy.mjs';
import {DEFAULT_CAPACITY} from './pool-capacity.mjs';
import {FIXED_CONCURRENCY,concurrencyPlan,finishConcurrency} from './ordinary-concurrency.mjs';

const log = value => console.log(JSON.stringify({ time: new Date().toISOString(), ...value }));
let stopping = false;
const wake = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; wake.abort(); });

export async function round({ recovery, coordinator,get, binding, previous, discoverLive = () => discover(get, binding), probeNode=p=>probe(get,p), persist = saveStatus, onProgress = () => {}, recorder, rotation }) {
  const started = Date.now();
  const roundId = randomUUID();
  const settings=rotation?.beginRound(started);
  onProgress();
  let lastPulse = started;
  const progress = async (completed, total) => {
    onProgress();
    // A large inventory can legitimately take longer than a minute during
    // failures. Report liveness only after actual work advances, never on an
    // unconditional timer that could conceal a stuck worker.
    if (Date.now() - lastPulse >= PERIOD) {
      lastPulse = Date.now();
      recorder?.meta('collectionProgress', { at: Date.now(), roundId, completed, total });
      log({ event: 'round_progress', completed, total, elapsedMs: Date.now() - started });
    }
  };
  let selected = [];
  let pendingProfile;
  let pendingTopology;
  try {
    const live = await discoverLive();
    const sameSource=previous.service==='up' && previous.profile===live.profile &&
      previous.kernel===(live.kernel??PROBE_KERNEL) && previous.probeInterface===(live.probeInterface??null);
    const plan=concurrencyPlan(settings,sameSource?previous.collection:null,recorder?.session,started);
    coordinator?.plan(plan,previous.collection,Date.now()-started);
    onProgress();
    // A profile UID is persisted shortly before the kernel applies it. Require
    // two successive stable inventories after a UID change; do not mistake
    // shared provider adapters (whose IDs can survive a switch) for a stuck reload.
    if (previous.profile && previous.profile !== live.profile) {
      pendingProfile = live.profile;
      pendingTopology = digest(live.nodes.map(p => [p.key, p.id]).sort());
      if (previous.pendingProfile !== pendingProfile || previous.pendingTopology !== pendingTopology) {
        recorder?.syncNodes(live.profile, []);
        throw fail('PROFILE_TRANSITION');
      }
    }
    if(rotation) {
      const existing=(previous.profile===live.profile?previous.selected??[]:[]).map(n=>n.key);
      const managed=recorder?.db.prepare('SELECT key FROM nodes WHERE active=1').all().map(n=>n.key)??[];
      rotation.sync(live,[...existing,...managed]);
      await rotation.apply(onProgress);
      await rotation.undoExclusions(onProgress);
      selected=rotation.selected(live);
    } else selected=selectNodes(live.nodes,previous.profile===live.profile?(previous.selected??[]).map(n=>n.key):[]).slice(0,DEFAULT_CAPACITY);
    recorder?.syncNodes(live.profile,selected);
    const previousNodes=new Map(previous.selected?.map(n=>[n.key,n]));
    for (const p of selected) {
      const oldNode = previousNodes.get(p.key);
      if (oldNode && (p.configVersion?oldNode.configVersion&&oldNode.configVersion!==p.configVersion:oldNode.id!==p.id)) recorder?.event('config_change', Date.now(), p.key);
      await progress(0, selected.length);
    }
    let completed = 0, active = 0, peakConcurrency = 0;
    const sample=async p=>{
      const detectionId = recorder?.begin(p, live.profile, roundId);
      peakConcurrency=Math.max(peakConcurrency,++active);
      let result;
      try { result = { ...p, ...await probeNode(p) }; }
      finally { active--; }
      if (recorder) { recorder.complete(detectionId, result); result.detectionId = detectionId; }
      await progress(++completed, selected.length);
      return result;
    };
    const preferred=recovery?.preferred(selected);
    const order=preferred?.size?selected.toSorted((a,b)=>Number(preferred.has(b.key))-Number(preferred.has(a.key))):selected;
    const results=await mapLimit(order,plan.limit,p=>coordinator?coordinator.run(p.key,()=>sample(p)):sample(p));
    const after = await discoverLive();
    const stillPresent = new Map(after.nodes.map(p => [p.key,p]));
    if (after.profile !== live.profile) {
      recorder?.syncNodes(after.profile, []);
      throw fail('PROFILE_CHANGED');
    }
    recovery?.check();
    recorder?.confirm(roundId, results.filter(r => stillPresent.get(r.key)?.id!==r.id).map(r => r.key),started);
    recorder?.syncNodes(after.profile, rotation ? rotation.selected(after) : selected.filter(n => stillPresent.has(n.key)));
    await mapLimit(results, plan.limit, async result => {
      const current = stillPresent.get(result.key);
      if (!current) { result.code = 'NODE_REMOVED'; result.up = false; return; }
      if (current.id !== result.id) { result.up = false; result.ping = null; result.code = 'NODE_CHANGED'; }
      await progress(completed, selected.length);
    });
    const policy=selected.length?null:rotation?.state?.()?.pool;
    const idle=!selected.length&&(policy?.mode==='manual'||Object.keys(policy?.holds??{}).length>0||rotation?.state?.()?.capacity===0);
    if(!selected.length&&!idle)throw fail('NO_ELIGIBLE_NODES');
    const collection={...roundHealth(results,{session:recorder?.session,roundId}),probeInterface:live.probeInterface??null};
    if(idle)collection.idle=true;
    collection.timeouts=results.filter(r=>classify(r)==='timeout').length;
    const healthy=recorder?collectionHealth(recorder,Date.now(),collection).ok:collection.total>0&&collection.errors===0;
    const durationMs=collection.completedAt-started;
    collection.concurrency=finishConcurrency(plan,durationMs,peakConcurrency,healthy&&!(plan.load?.restMs));
    recorder?.meta('collectionRound',collection);
    if(!healthy)rotation?.collectionError();
    const status = { collection, kernel:live.kernel??PROBE_KERNEL, probeInterface:live.probeInterface??null, profile: live.profile, version: live.version, pid: process.pid, startedAt:started,
      actualIntervalMs:previous.startedAt?started-previous.startedAt:null, peakConcurrency,
      completedAt: new Date(collection.completedAt).toISOString(), durationMs,
      overrunMs: Math.max(0, durationMs - PERIOD),
      service: healthy?'up':'down', error:healthy?null:'COLLECTION_UNAVAILABLE', selected: results };
    await persist(status);
    if(rotation) {
      rotation.sync(after);
      await rotation.apply(onProgress);
      await rotation.undoExclusions(onProgress);
      await rotation.finishRound({onProgress,roundId,verifyQuality:async candidate=>{
        const node=after.nodes.find(n=>n.key===candidate.key&&n.configVersion===candidate.configVersion);
        if(!healthy||!node?.id)return false;
        const result=await (coordinator?coordinator.run(node.key,()=>probeNode(node)):probeNode(node));
        const inventory=await discoverLive();
        return classify(result)==='success'&&inventory.profile===after.profile&&
          inventory.nodes.some(n=>n.key===node.key&&n.configVersion===node.configVersion&&n.id===node.id);
      },sampledKeys:selected.map(n=>n.key),healthyKeys:results.filter(r=>
        after.nodes.some(n=>n.key===r.key&&n.id===r.id)&&VALID_TYPES.has(classify(r))).map(r=>r.key)});
      status.monitoredKeys=rotation.selected(after).map(n=>n.key);
      await persist(status);
    }
    log({ event: 'round', nodes: results.length, up: results.filter(p => p.up).length, durationMs, overrunMs: status.overrunMs, concurrency:collection.concurrency });
    return status;
  } catch (e) {
    const code = safeError(e);
    rotation?.collectionError();
    const collection=roundHealth([],{session:recorder?.session,roundId,error:code});
    recorder?.meta('collectionRound',collection);
    recorder?.abandon(roundId, code.startsWith('PROFILE_') ? 'config_change' : 'collection_error');
    // Discovery errors retain membership; only successful discovery removes nodes.
    const status = { ...previous, collection, peakConcurrency:null, kernel:null, version:null, probeInterface:null, pendingProfile, pendingTopology, service: 'down', error: code, pid: process.pid, completedAt: new Date().toISOString() };
    await persist(status);
    log({ event: 'round_error', code });
    return status;
  }
}

async function main() {
  const lock = await acquireServiceLock('mihomo-kuma', ROOT);
  normalizeMonitorPriority();
  let recorder;
  let rotation;
  let heartbeat;
  let catalog,exitCheck,database,coordinator;
  let lastPrune = Date.now();
  const stopRecorder = () => { if (recorder) { try { recorder.stop(); recorder.close(); } catch {} recorder = null; } };
  try {
    coordinator=new ProbeCoordinator('ordinary');
    recorder = new StabilityStore();
    const recovery=new MonitorRecovery(recorder);
    await recovery.sync();
    recorder.start();
    rotation=new Rotation(recorder);
    rotation.recover();
    // Exit hooks are synchronous so SQLite can persist the boundary on normal shutdown.
    process.once('exit', stopRecorder);
    heartbeat = setInterval(() => { try { recovery.tick(); if(recovery.pending==null)recorder.touch(); } catch { log({ event: 'storage_error', code: 'SQLITE_WRITE_FAILED' }); process.exit(1); } }, 10000);
    database=new GeoDatabase(ROOT,{log}).start(()=>recorder.meta('geolocation')?.enabled!==false);
    const geo=new Geolocation(recorder,database);
    // UnifiedCatalog reads the encrypted library and starts isolated cores.
    // The desktop client's optional named pipe is only for legacy discovery.
    catalog=await new SourceCatalog({root:ROOT,store:recorder}).init();
    let previous = await loadStatus();
    log({ event: 'started', pid: process.pid, periodSeconds: 60, concurrency: FIXED_CONCURRENCY, adaptiveConcurrency:rotation.state().adaptiveConcurrency??true, timeoutMs: 8000 });
    // Installing the recorder/restarting PM2 must not inject an extra probe round.
    const previousEnd = Date.parse(previous.completedAt);
    if (Number.isFinite(previousEnd) && Number.isFinite(previous.durationMs)) {
      const nextDue = previousEnd + Math.max(0, PERIOD - previous.durationMs);
      await sleep(Math.max(0, Math.min(PERIOD, nextDue - Date.now())), undefined, { signal: wake.signal }).catch(() => {});
    }
    if (stopping) return;
    do {
      const started = performance.now();
      let watchdog;
      const onProgress = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => { log({ event: 'watchdog', code: 'NO_PROGRESS_55S' }); process.exit(1); }, 55_000);
      };
      onProgress();
      try {
        await recovery.sync();
        let live, route;
        previous = await round({ recovery, previous, onProgress, recorder, rotation, coordinator,
          // Freeze the inventory for a whole round. Changes are applied only
          // at its boundary; the source version accompanies every observation.
          discoverLive:async()=>{
            if (live) { await confirmProbeInterface(route,()=>recovery.route()); return live; }
            route = await recovery.route();
            await catalog.setProbeInterface(route);
            live = {...await catalog.sync(),probeInterface:route.name};
            return live;
          },probeNode:p=>probe((...args)=>catalog.getFor(p)(...args),p) });
        // Start one isolated check after sampling. A slow check skips the next
        // maintenance slot without delaying ordinary collection or its watchdog.
        const maintenanceStart=Date.now();onProgress();
        if (!exitCheck && live && !previous.error?.startsWith('PROBE_INTERFACE_')) exitCheck=geo.tick({token:loadToken,resolveNode:async job=>{
          const source=catalog.state(),node=source.nodes[job.key];
          return node?.present&&source.sources[node.sourceId]?.enabled&&node.configVersion===job.configVersion?node:null;
        },openSession:node=>openMultiSession(catalog,node)})
          .catch(e=>log({event:'exit_check_error',code:safeError(e)})).finally(()=>{exitCheck=null;});
        onProgress();previous.maintenanceMs=Date.now()-maintenanceStart;await saveStatus(previous);
        if (Date.now() - lastPrune > 3600000) { recorder.prune(); lastPrune = Date.now(); }
        if (process.argv.includes('--once') && previous.service !== 'up') process.exitCode = 1;
      }
      catch (e) { recorder.event('collection_error'); rotation.collectionError(); log({ event: 'connection_error', code: safeError(e) }); if (process.argv.includes('--once')) process.exitCode = 1; }
      finally { clearTimeout(watchdog); }
      if (process.argv.includes('--once') || stopping) break;
      await sleep(Math.max(previous?.collection?.concurrency?.load?.restMs??0, PERIOD - (performance.now() - started)), undefined, { signal: wake.signal }).catch(() => {});
    } while (!stopping);
  } finally { await exitCheck; await database?.close(); clearInterval(heartbeat); await catalog?.close(); stopRecorder(); coordinator?.close(); lock.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { log({ event: 'fatal', code: safeError(e) }); process.exitCode = 1; });
}
