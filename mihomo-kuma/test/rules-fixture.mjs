import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {addresses,defaults} from '../quality-model.mjs';
import {QualityStore} from '../quality-store.mjs';
import {DAY,defaultBook} from '../rule-model.mjs';

export function addSpeeds(store,pool,rows,now){
  const insert=store.qualityDb.prepare("INSERT INTO samples(target,version,at,mbps,bytes,elapsed,reason) VALUES(?,?,?,?,1024,4,'LIMIT')");
  const urls=addresses(defaults());
  const details=store.qualityDb.prepare('INSERT INTO sample_details(sample,endpoint) VALUES(?,?)');
  rows.forEach((n,i)=>{
    for(let j=0;j<9;j++){
      const {lastInsertRowid}=insert.run(pool+':'+n.key,n.configVersion,now-j*DAY/2,(i===0?1:15)+j/4);
      details.run(lastInsertRowid,urls[j%urls.length]);
    }
  });
}
export async function ordinaryFixture(t,{now=Date.now(),mode='preview',file=':memory:',qualityFile=':memory:'}={}){
  const store=new StabilityStore(file),q=new QualityStore(qualityFile);
  t.after(()=>{store.close();q.close();});
  store.qualityDb=q.db;store.start(now-6*DAY);
  const rotation=new Rotation(store),book=defaultBook();
  book.plans[0].ordinary.mode=mode;
  store.meta('ruleBook',book);
  rotation.configure({capacity:5,regionRules:{},period:'6h'},now-6*DAY);
  const nodes=Array.from({length:8},(_,i)=>({name:'测试线路 '+(i+1),id:'i'+i,key:'n'+i,region:'JP',configVersion:'v'+i,sourceId:'s'}));
  rotation.sync({profile:'ordinary',nodes},[],now-5*DAY);
  await rotation.apply(undefined,()=>now-5*DAY);
  store.transaction(()=>{
    for(let i=359;i>=0;i--){
      const at=now-i*60000,round='r'+i;
      for(const n of nodes.slice(0,5)){
        const id=store.begin(n,'ordinary',round,at);
        store.complete(id,{phase:'evidence',code:'HTTP_204_VERIFIED',detectedAt:at,completedAt:at,ping:30});
      }
      store.confirm(round);
    }
  });
  const state=rotation.state();
  state.nextDue=now+60000;state.lastRoundAt=now;state.lastStartedAt=now;
  rotation.save(state);store.touch(now);
  addSpeeds(store,'ordinary',nodes.slice(0,5),now);
  return {store,q,book,rotation,nodes,now,keys:nodes.slice(0,5).map(n=>n.key)};
}
