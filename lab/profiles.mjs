import {chainClient} from '../mihomo-kuma/test/chain-client-fixture.mjs';
import {writeFile,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const ports={fronts:[18901,18902],back:18903,destination:18904,feed:18905};
export async function profiles(target,mieru=false){
 const node=(name,port)=>({config:{name,type:'http',server:'127.0.0.1',port}});
 const wire={fronts:ports.fronts.map((port,i)=>node('f'+(i+1),port)),back:node('b1',ports.back)};
 if(mieru){
  if(target!=='cmfa')throw Error('Mieru replay requires CMFA');
  for(const [i,{config}] of wire.fronts.entries())Object.assign(config,{type:'mieru',transport:'TCP',username:'u'+i,password:'p'+i});
 }
 const {m,evidence}=await chainClient(target,wire);
 const policy=['openclash','cmfa','clashmi'].includes(target)?
  {type:'fallback',interval:2,url:'http://127.0.0.1:'+ports.destination+'/health',timeout:1500}:{type:'select'};
 await m.draft({settings:{fixedBack:'b1',policy}});
 const p=(await m.prepare()).public;
 if(p.errors.length)throw Error(p.errors.join(' '));
 const initial=await m.generate(p.token,p.token);
 evidence.chain.ranking.targets[0].rankingEligible=false;
 await m.run();
 const updated=m.publishedLast.output;
 await m.rollback();
 if(initial===updated||initial!==m.publishedLast.output)throw Error('Unexpected version');
 return {initial,updated,rollback:m.publishedLast.output};
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const dir=join(import.meta.dirname,'../diagnostics/guest');
 await mkdir(dir,{recursive:true});
 for(const target of ['openclash','cmfa','clashmi','v2rayn','v2rayng','singbox']){
  for(const [version,body] of Object.entries(await profiles(target))){
   await writeFile(join(dir,target+'-'+version+(['openclash','cmfa','clashmi'].includes(target)?'.yaml':'.json')),body);
  }
 }
}
