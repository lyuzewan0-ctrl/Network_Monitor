// Only for desktop-owned, stopped installations. External managers keep their own backup policy.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {DatabaseSync, backup} from 'node:sqlite';
import {protectExports} from '../platform/windows/permissions.mjs';

const base = path.resolve('../Backups');
const roots = ['mihomo-kuma/runtime','proxy-sync/runtime','network-monitor.local.json',
  'mihomo-kuma/publication-network.json','proxy-sync/monitor.config.json','proxy-sync/config.json'];
const join = path.join;
const digest = async file => {
  const sum = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) sum.update(chunk);
  return sum.digest('hex');
};
function files(dir, name) {
  const file = join(dir,name);
  const stat = fs.lstatSync(file,{throwIfNoEntry:false});
  if (!stat) return [];
  if (stat.isSymbolicLink()) throw Error('LINK');
  if (stat.isDirectory()) return fs.readdirSync(file).flatMap(n=>files(dir,join(name,n)));
  if (!stat.isFile()) throw Error('TYPE');
  return [path.normalize(name)];
}
function check(file) {
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    const rows=db.prepare('PRAGMA quick_check').all();
    if(rows.length!==1 || rows[0].quick_check!=='ok') throw Error('DATABASE');
  } finally {db.close();}
}
async function snapshot() {
  const name = new Date().toISOString().replaceAll(':','-')+'-'+randomUUID();
  const temp = join(base,'.pending-'+name);
  fs.mkdirSync(temp);
  const entries = [];
  for (const f of roots.flatMap(n=>files('.',n))) {
    if (/\.sqlite-(wal|shm)$/.test(f)) continue;
    const out = join(temp,f);
    fs.mkdirSync(path.dirname(out),{recursive:true});
    if (f.endsWith('.sqlite')) {
      const db = new DatabaseSync(f,{readOnly:true});
      try {await backup(db,out);} finally {db.close();}
      check(out);
    } else {
      fs.copyFileSync(f,out);
      if(await digest(f)!==await digest(out)) throw Error('COPY');
    }
    entries.push([f,await digest(out)]);
  }
  fs.writeFileSync(join(temp,'manifest.json'),JSON.stringify(entries));
  fs.renameSync(temp,join(base,name));
}
async function restore() {
  const name=fs.readdirSync(base).filter(n=>/^\d{4}-.*Z-[a-f\d-]{36}$/.test(n)).sort().at(-1);
  if(!name) throw Error('EMPTY');
  const dir=join(base,name);
  if(fs.lstatSync(dir).isSymbolicLink()) throw Error('LINK');
  const entries=new Map(JSON.parse(fs.readFileSync(join(dir,'manifest.json'),'utf8')));
  const staged=join(base,'.restore-'+randomUUID());
  fs.mkdirSync(staged);
  for(const f of roots.flatMap(n=>files(dir,n))) {
    if (/\.sqlite-(wal|shm)$/.test(f)) continue;
    const out=join(staged,f);
    fs.mkdirSync(path.dirname(out),{recursive:true});
    fs.copyFileSync(join(dir,f),out);
    if(await digest(out)!==entries.get(f)) throw Error('HASH');
    entries.delete(f);
    if(f.endsWith('.sqlite')) check(out);
  }
  if(entries.size || !fs.existsSync(join(staged,'mihomo-kuma/runtime'))) throw Error('INCOMPLETE');
  await snapshot();
  const previous=join(base,'.before-'+randomUUID());
  const undo=[];
  function move(from,to){
    if(!fs.existsSync(from)) return;
    fs.mkdirSync(path.dirname(to),{recursive:true});
    fs.renameSync(from,to);
    undo.unshift(()=>fs.renameSync(to,from));
  }
  try {
    for(const f of roots){ move(f,join(previous,f)); move(join(staged,f),f); }
  } catch(e) {for(const revert of undo) revert(); throw e;}
}
if(!fs.existsSync('mihomo-kuma/runtime') && process.argv[2]==='upgrade') process.exit(0);
fs.mkdirSync(base,{recursive:true});
if(fs.lstatSync(base).isSymbolicLink()) throw Error('LINK');
await protectExports(base);
if(process.argv[2]==='restore') await restore();
else await snapshot();
