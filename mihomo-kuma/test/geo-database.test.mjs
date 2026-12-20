import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Readable} from 'node:stream';
import {gzipSync} from 'node:zlib';
import {GeoDatabase,locate,unpack} from '../geo-database.mjs';

const sample={country:{iso_code:'US'},subdivisions:[{names:{en:'California','zh-CN':'加利福尼亚州'}}],
  city:{names:{en:'Mountain View'}}};
const reader={metadata:{databaseType:'DBIP-City-Lite',buildEpoch:new Date('2026-12-01')},get:()=>sample};

test('MMDB lookup accepts both address families, prefers Chinese, omits unavailable fields and rejects malformed countries',()=>{
  for(const ip of ['192.0.2.1','2001:db8::1']){
    assert.deepEqual(locate(reader,ip),{region:'US',subdivision:'加利福尼亚州',city:'Mountain View',edition:'2026-12',source:'DBIP-City-Lite'});
    assert.equal(locate({...reader,get:()=>({country:sample.country})},ip).city,null);
    assert.equal(locate({...reader,get:()=>({country:{iso_code:'USA'}})},ip),null);
    assert.equal(locate({...reader,get:()=>null},ip),null);
  }
  assert.equal(locate(reader,'invalid'),null);
});

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'geo-local-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const state={now:Date.parse('2026-12-15'),calls:[],fail:new Set()};
  const options={clock:()=>state.now,fetchFile:async(kind,edition,file)=>{
    state.calls.push([kind,edition]);
    if(state.fail.has(kind))throw Error('offline');
    const data=JSON.stringify({kind,edition:state.wrong??edition});
    await unpack(Readable.from([gzipSync(data)]),file);
  },read:async file=>({...JSON.parse(await fs.readFile(file,'utf8')),mtime:(await fs.stat(file)).mtimeMs,reader})};
  return Object.assign(state,{root,options,db:new GeoDatabase(root,options)});
}

test('collectors share a single download, retain a valid file after failed or mismatched updates, then recover',async t=>{
  const f=await fixture(t),other=new GeoDatabase(f.root,f.options);
  await Promise.all([f.db.refresh(),other.refresh(),f.db.refresh()]);
  await Promise.all([f.db.refresh(),other.refresh()]);
  assert.equal(f.calls.length,1);
  assert.equal(other.version,'city-2026-12');
  f.now=Date.parse('2027-01-01');
  f.fail.add('city');
  await f.db.refresh();await f.db.refresh();
  assert.equal(f.calls.length,2);
  assert.equal(f.db.version,'city-2026-12');
  f.fail.clear();f.wrong='2024-01';f.now+=3600000;
  await f.db.refresh();
  assert.equal(JSON.parse(await fs.readFile(f.db.file)).edition,'2026-12');
  f.wrong=null;f.now+=3600000;
  await f.db.refresh();
  assert.equal(f.db.version,'city-2027-01');
  await f.db.close();await other.close();
});

test('first install can fall back to country data, upgrade later, and reject an invalid MMDB',async t=>{
  const f=await fixture(t);
  f.fail.add('city');await f.db.refresh();
  assert.equal(f.db.version,'country-2026-12');
  f.fail.clear();f.now+=6*3600000;await f.db.refresh();
  assert.equal(f.db.version,'city-2026-12');
  const bad=new GeoDatabase(f.root,{...f.options,read:undefined});
  await bad.refresh();
  assert.equal(bad.version,null);
  assert.equal(bad.lookup('8.8.8.8'),null);
  await bad.close();await f.db.close();
});

test('DB-IP attribution appears on the shared monitoring and export pages',async()=>{
  for(const name of ['workspace','export']){
    const html=await fs.readFile(new URL('../stability-web/'+name+'.html',import.meta.url),'utf8');
    assert.ok(html.includes('href="https://db-ip.com/"')&&html.includes('IP Geolocation by DB-IP'));
    assert.ok(html.includes('https://creativecommons.org/licenses/by/4.0/'));
  }
});
