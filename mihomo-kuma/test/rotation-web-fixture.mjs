// Explicit opt-in, memory-only browser fixture. Never opens the production DB,
// Kuma, Mihomo or a filesystem-backed statistics store.
import {StabilityStore} from '../stability-store.mjs';
import {Rotation} from '../rotation.mjs';
import {createServer} from '../stability-server.mjs';
import {geoState} from '../geolocation.mjs';
if(!process.argv.includes('--run'))throw new Error('USE_EXPLICIT_RUN_FLAG');
const store=new StabilityStore(':memory:');const start=Date.now()-25*3600000;store.start(start);
const rotation=new Rotation(store);
const nodes=Array.from({length:52},(_,i)=>({key:'fixture-'+i,name:'隔离验收节点 '+i,region:i%2?'HK':'US',id:'runtime-'+i}));
rotation.sync({profile:'isolated-fixture',nodes},nodes.slice(0,45).map(n=>n.key),start);
await rotation.apply(()=>{},()=>start);
for(const n of nodes.slice(0,45))for(let i=0;i<(n.key==='fixture-44'?10:30);i++){
  const at=Date.now()-(30-i)*60000,id=store.begin(n,'isolated-fixture','fixture-round',at);
  store.complete(id,{code:i<Number(n.key.split('-')[1])%6?'API_HTTP_504':'HTTP_204_VERIFIED',phase:i<Number(n.key.split('-')[1])%6?'delay':'evidence',detectedAt:at,completedAt:at,ping:100});
}
store.confirm('fixture-round');store.touch();const s=rotation.state();s.lastRoundAt=Date.now();rotation.save(s);
const geo=geoState(store);
for(const n of [nodes[0],nodes[1],nodes[44],nodes[45],nodes[46],nodes[47]])geo.results[n.key]={valid:{nodeKey:n.key==='fixture-47'?'wrong-key':n.key,sourceId:null,configVersion:n.key==='fixture-46'?'old-version':n.id,region:n.key==='fixture-44'?'US':n.key==='fixture-1'?'SG':'JP',ip:'192.0.2.10',source:'IPinfo Lite · 隔离模拟',queriedAt:Date.now()-(n.key==='fixture-45'?8:0)*86400000,verifiedAt:Date.now()},lastAttemptAt:Date.now()};
store.meta('geolocation',geo);
geo.results['fixture-1'].error='http_rate_limited';geo.results['fixture-1'].finishedAt=Date.now();
geo.results['fixture-2']={error:'tun_interference',lastAttemptAt:Date.now(),finishedAt:Date.now()};
store.meta('geolocation',geo);
const timer=setInterval(()=>store.touch(),10000);const server=createServer(store);
server.listen(3013,'127.0.0.1',()=>console.log('ISOLATED_BROWSER_FIXTURE http://127.0.0.1:3013'));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{clearInterval(timer);server.close(()=>{store.close();process.exit(0);});});
