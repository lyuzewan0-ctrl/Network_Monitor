import assert from 'node:assert/strict';
import {fixture} from './publication-fixture.mjs';
export async function seeded(t){
 const f=await fixture(t);if(!f)return;
 const {id}=(await f.control('')).sources.find(s=>s.kind==='front');
 f.feed.front=[1,2].map(i=>({type:'ss',name:'测试'+i,server:'127.0.0.1',port:19200+i,cipher:'aes-128-gcm',password:'synthetic-password'}));
 await f.control('/settings',{id,enabled:true,intervalMinutes:1,url:'https://fixtures.invalid/front?key=subscription-key'});
 await f.service.tick();
 const keys=f.service.manager.data.sources[id].nodes.map(n=>n.key);
 assert.equal(keys.length,2);
 const api=(target,profile='')=>(route,value,status)=>f.control('/ordinary'+(profile?'/profiles/'+profile:'')+'/'+route+'?target='+target,value,status);
 return {f,keys,api};
}
