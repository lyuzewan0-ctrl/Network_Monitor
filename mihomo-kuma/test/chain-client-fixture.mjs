import {ExportManager} from '../export-manager.mjs';
import {fixture,now} from './export-fixture.mjs';
import {digest} from '../core.mjs';
import {registryFor} from '../export-clients.mjs';

export const chainTargets=Object.entries(registryFor(false)).filter(([,c])=>c.experimental).map(([id])=>id);
export function monitored(data){
 const batch={targets:[]},ranking={targets:[]},exits=[];
 for(const back of data.sources.b.nodes)for(const [i,f] of data.sources.s.nodes.entries()){
  const key=digest(['chain-link-v1',f.sourceId,f.key,back.sourceId,back.key]);
  const configVersion=digest([f.configVersion,back.configVersion]);
  const row={key,configVersion,frontKey:f.key,backKey:back.key};
  batch.targets.push(row);
  ranking.targets.push({...row,coverage:{ratio:1},samples:1440,rankingEligible:true,riskScore:i*3,p95:30+i});
  exits.push({key,version:configVersion,verified:true,ip:'192.0.2.8',at:now-1000});
 }
 return {ordinary:[],healthy:true,chain:{batch,ranking,exits,settings:{exitEveryMs:21600000}}};
}
export async function chainClient(target,wire,real=false){
 const {data}=fixture();
 data.sources.s.nodes.length=2;
 data.sources.b.nodes.length=1;
 if(wire){
  for(const [i,f] of data.sources.s.nodes.entries())f.config=wire.fronts[i].config;
  data.sources.b.nodes[0].config=wire.back.config;
 }
 const evidence=monitored(data);
 let state={},time=now;
 const vault={read:async()=>structuredClone(state),write:async v=>{state=structuredClone(v);}};
 const restart=()=>new ExportManager(import.meta.dirname,{target,vault,library:()=>data,evidence:()=>evidence,
  publish:async()=>{},...real?{}:{validate:async()=>{}},clock:()=>time}).init();
 const m=await restart();
 return {m,data,evidence,restart,advance:ms=>time+=ms};
}
