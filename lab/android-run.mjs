import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import http from 'node:http';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {profiles,ports} from './profiles.mjs';
import {pathFixture} from '../mihomo-kuma/test/path-wire-fixture.mjs';

const [target,...steps]=process.argv.slice(2);
assert.ok(['cmfa','v2rayng'].includes(target));
const mieru=process.env.NM_ANDROID_MIERU==='1';
const cmfa=target==='cmfa',sdk=join(import.meta.dirname,'../diagnostics/research');
const exec=promisify(execFile);
const env={...process.env,ANDROID_ADB_SERVER_PORT:'15037',ANDROID_USER_HOME:join(sdk,'nm-user-v1'),ANDROID_SDK_HOME:join(sdk,'nm-user-v1')};
const adb=async(...args)=>(await exec(join(sdk,'platform-tools','adb.exe'),['-P','15037','-s','emulator-5576',...args],{windowsHide:true,env,timeout:20000})).stdout.trim();
assert.equal((await adb('emu','avd','name')).split(/\s/)[0],'nm-isolated');
const shell=(...args)=>adb('shell',...args);
const packageName=cmfa?'com.github.metacubex.clash.meta':'com.v2ray.ang';
const activity=cmfa?'com.github.kr328.clash.MainActivityAlias':'.ui.main.MainActivity';
// UI coordinates are tied to the pinned 720x1280, English API 33 image.
function replay(){
 const actions=['open','1600','maybe=permission_deny.*button',cmfa?'maybe=Running text':'maybe=Stop service'];
 for(const version of ['initial','updated','rollback']){
  actions.push(version,...cmfa?
   ['tap=Profile text','620,247','tap=Update text','2400','downloaded','back','tap=Tap to start','maybe=^OK',mieru?'9000':'3100']:
   ['tap=Open navigation','tap=Subscriptions','tap=Update subscriptions','options','tap=^OK$','2500','downloaded','back',
    'maybe=import sub','252,324','tap=Start service','maybe=^OK','2500']);
  actions.push(version==='updated'?'probe=f2/b1':'probe=f1/b1');
  if(version==='initial'&&(!mieru||process.env.NM_NO_OUTAGE!=='1')){
   if(cmfa)actions.push('first-down','7000','probe=f2/b1');
   actions.push('all-down','probe=blocked','recover');
  }
  actions.push(cmfa?'tap=Running text':'tap=Stop service');
 }
 return actions;
}
if(!steps.length||steps[0]==='setup'){
 // Install the loopback subscription only once per disposable AVD.
 const installed=(await shell('dumpsys','package',packageName)).includes('versionName=');
 assert.ok(installed);
 assert.doesNotMatch(await shell('ip','route','show','table','all'),/^default .* dev (wlan|eth|rmnet)/m);
 if(steps.shift()==='setup'){
  steps.push('open','1800','maybe=permission_deny.*button','import','1600',...cmfa?
   ['tap=^Save','2700','downloaded','open','tap=Profile text','236,249','back',
    'tap=Settings text','tap=Override text','tap=Mixed Port','360,408','text=7890','tap=^OK','back','back']:
   ['downloaded']);
 }
 steps.push(...replay());
}
const data=await profiles(target,mieru);
let version='initial',fetches=0;
const server=http.createServer((req,res)=>{
 if(req.url!=='/lab'+(cmfa?'.yaml':'.json'))return res.writeHead(404).end();
 console.log('download',target,version);fetches++;
 res.writeHead(200,{'content-type':cmfa?'application/yaml':'application/json','cache-control':'no-store'});
 res.end(data[version]);
});
const cleanup=[];
async function ui(){
 await shell('uiautomator','dump','/data/local/tmp/nm.xml');
 const doc=await shell('cat','/data/local/tmp/nm.xml');
 const rows=[];
 for(const [node] of doc.matchAll(/<node [^>]+>/g)){
  const attrs=Object.fromEntries([...node.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>m.slice(1)));
  const box=attrs.bounds.match(/\d+/g).map(Number);
  const label=[attrs.checkable==='true'?attrs.checked:null,attrs.text,attrs['content-desc'],attrs['resource-id'].split('/')[1]].filter(Boolean).join(' ');
  if(label||attrs.clickable==='true')rows.push({x:(box[0]+box[2])>>1,y:(box[1]+box[3])>>1,label});
 }
 return rows;
}
async function probe(expected){
 const port=await adb('forward','tcp:0','tcp:'+(cmfa?7890:10808));
 const prior=wire.fronts.reduce((sum,f)=>sum+f.blocked,0);
 try{
  const {stdout}=await exec('curl',['-q','--noproxy','',cmfa?'--proxy':'--socks5-hostname','127.0.0.1:'+port,
   '-si','--max-time','5',wire.url.replace('/health','/traffic')],{windowsHide:true}).catch(()=>({stdout:''}));
  const path=stdout.match(/x-test-route: (\S+)/i)?.[1]??'blocked';
  console.log('traffic',path,'health',wire.health.slice(-4),'rejected',wire.fronts.map(f=>f.blocked),'unexpected',wire.unexpected.length,'externalBlocked',wire.refused.length);
  if(expected==='blocked')assert.ok(wire.fronts.reduce((sum,f)=>sum+f.blocked,0)>prior);
  if(wire.unexpected.length)console.log([...new Set(wire.unexpected.map(s=>s.includes(':')?'rejected port '+s.split(':').at(-1):s))]);
  assert.equal(path,expected);assert.equal(wire.unexpected.length,0);
 }finally{await adb('forward','--remove','tcp:'+port);}
}
const wire=await pathFixture({after:fn=>cleanup.push(fn)},ports);
try{
 if(mieru){
  const {startInstance}=await import('../mihomo-kuma/geo-instance.mjs');
  const {createServer}=await import('node:net');
  for(const [i,front] of wire.fronts.entries()){
   const socket=createServer().listen(0,'127.0.0.1');
   await once(socket,'listening');
   const {port}=socket.address();
   await new Promise(r=>socket.close(r));
   const listener={name:'entry',type:'mieru',listen:'127.0.0.1',port,transport:'TCP',users:{['u'+i]:'p'+i}};
   const start=()=>startInstance({listeners:[listener],proxies:[front.config],rules:['MATCH,'+front.key]},{kernel:'mihomo'});
   let core=await start();
   front.reset=async()=>{await core.close();core=await start();};
   cleanup.push(()=>core.close());
   front.receiverPort=port;
  }
 }
 server.listen(0,'127.0.0.1');await once(server,'listening');
 cleanup.push(()=>server.close());
 for(const [guest,local] of [[ports.feed,server.address().port],[ports.back,wire.back.config.port],
   [ports.destination,wire.destination],...wire.fronts.map((f,i)=>[ports.fronts[i],f.receiverPort??f.config.port])]){
  await adb('reverse','--no-rebind','tcp:'+guest,'tcp:'+local);
  cleanup.push(()=>adb('reverse','--remove','tcp:'+guest));
 }
 const url='http://127.0.0.1:'+ports.feed+'/lab'+(cmfa?'.yaml':'.json');
 for(const step of steps){
  if(step==='open')await shell('am','start','-n',packageName+'/'+activity);
  else if(step==='import')await shell('am','start','-a','android.intent.action.VIEW','-d',
   (cmfa?'clashmeta':'v2rayng')+'://install-config?url='+encodeURIComponent(url),packageName);
  else if(step==='screen')for(const r of await ui())console.log(r.x+','+r.y,r.label);
  else if(step==='ports')console.log(await shell('ss','-ltn'));
  else if(/^text=\d+$/.test(step))await shell('input','text',step.slice(5));
  else if(step==='back')await shell('input','keyevent','BACK');
  else if(step==='first-down')wire.fronts[0].disabled=true;
  else if(step==='all-down')for(const f of wire.fronts)f.disabled=true;
  else if(step==='recover'){
   for(const f of wire.fronts){
    f.disabled=false;
    if(mieru&&process.env.NM_RESTART_RECEIVER==='1')await f.reset();
   }
  }
  else if(step==='options'){
   const list=await ui();
   assert.ok(list.some(r=>r.label.startsWith('Update subscription')));
   for(const [x,y,checked] of [[548,220,true],[548,448,false]]){
    const row=list.find(r=>r.x===x&&r.y===y);
    assert.match(row?.label??'',/^(true|false)/);
    if(row.label.startsWith(String(!checked)))await shell('input','tap',String(x),String(y));
   }
  }
  else if(step==='downloaded'){assert.ok(fetches>0);fetches=0;}
  else if(Object.hasOwn(data,step)){version=step;fetches=0;}
  else if(step.startsWith('probe='))await probe(step.slice(6));
  else if(/^\d+$/.test(step)){await wait(Number(step));continue;}
  else if(/^\d+,\d+$/.test(step))await shell('input','tap',...step.split(','));
  else if(step.startsWith('tap=')||step.startsWith('maybe=')){
   const re=new RegExp(step.split('=')[1],'i'),row=(await ui()).find(r=>re.test(r.label));
   if(row)await shell('input','tap',String(row.x),String(row.y));
   else if(step.startsWith('tap='))throw Error('Missing '+re);
  }else throw Error('Unknown test step');
  await wait(600);
 }
 assert.equal(wire.unexpected.length,0);
}finally{for(const fn of cleanup.reverse())await fn();}
