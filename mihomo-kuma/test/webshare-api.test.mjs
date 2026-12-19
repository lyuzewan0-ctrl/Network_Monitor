import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import https from 'node:https';
import {webshareRecords,usesWebshareAPI} from '../webshare-api.mjs';
import {downloadIndependent,webshareListURL} from '../../shared/download.mjs';
import {SourceVault} from '../source-vault.mjs';
import {SubscriptionManager} from '../subscription-manager.mjs';

const key='test-only-secret-value-1234';
const row={proxy_address:'192.0.2.1',port:1080,username:'user',password:'a:b',valid:true};
const page=(results=[row],count=results.length,next=null)=>Buffer.from(JSON.stringify({results,count,next}));
test('Webshare rebuilds pagination locally and excludes invalid proxies',async()=>{
 const urls=[];
 const records=await webshareRecords(key,async(u,k)=>{
  urls.push(u.href);assert.equal(k,key);
  return urls.length===1?page([row],2,'https://example.org/redirect'):page([{...row,proxy_address:'192.0.2.2',valid:false}],2);
 });
 assert.deepEqual(records,[{server:row.proxy_address,port:1080,username:'user',password:'a:b'}]);
 assert.deepEqual(urls,[1,2].map(i=>webshareListURL+'&page='+i+'&page_size=100'));
});
test('incomplete, duplicated, malformed, empty and inconsistent lists fail closed',async()=>{
 for(const b of [Buffer.from('not json'),page([row],2),page([row,row]),page([]),page([{...row,port:0}]),
  page([{...row,password:'x\ny'}]),page([{...row,valid:false}]),page([row],1,'more')]){
  await assert.rejects(webshareRecords(key,async()=>b),/SUBSCRIPTION_/);
 }
 const pages=[page([row],2,'more'),page([{...row,proxy_address:'192.0.2.2'}],3,'more')];
 await assert.rejects(webshareRecords(key,async()=>pages.shift()),/SUBSCRIPTION_WEBSHARE_RESPONSE/);
});
test('only the exact Webshare back source uses API auth, and redirects never receive the key',async t=>{
 assert.equal(usesWebshareAPI({kind:'front',url:webshareListURL}),false);
 assert.equal(usesWebshareAPI({kind:'back',url:webshareListURL+'&extra=1'}),false);
 const calls=[];
 t.mock.method(https,'get',(url,opts,callback)=>{
  calls.push({url,opts});
  const req=new EventEmitter();
  queueMicrotask(()=>{callback({statusCode:302,headers:{location:'https://example.org'},resume(){}});req.emit('close');});
  return req;
 });
 for(const u of ['https://example.org/api/v2/proxy/list/','https://proxy.webshare.io/other']){
  await assert.rejects(downloadIndependent(u,0,false,key),/SUBSCRIPTION_WEBSHARE_AUTH/);
 }
 await assert.rejects(downloadIndependent(webshareListURL,0,false,key),{message:'SUBSCRIPTION_WEBSHARE_HTTP',statusCode:302});
 assert.equal(calls.length,1);
 assert.equal(calls[0].opts.headers.Authorization,'Token '+key);
 assert.equal(calls[0].opts.rejectUnauthorized,true);
 assert.ok(!calls[0].url.href.includes(key));
});
test('switching preserves identity, binds key to source, and retains last good snapshot on HTTP errors',async t=>{
 let bound='b',calls=0;
 t.mock.method(SourceVault.prototype,'read',async()=>({sourceId:bound,key}));
 const m=new SubscriptionManager('.',{
  vault:{read:async()=>({sources:{b:{id:'b',kind:'back',url:'https://example.org/list',nodes:[],enabled:true,intervalMs:60000}},chain:{}}),write:async()=>{}},
  fetch:async()=>Buffer.from('192.0.2.1:1080:user:a:b'),
  direct:async(u,r,a,k)=>{
   assert.equal(k,key);
   if(++calls>1)throw Object.assign(Error('SUBSCRIPTION_WEBSHARE_HTTP'),{statusCode:403});
   return page();
  },validate:async()=>{},readKernel:()=> 'concord'
 });
 await m.init();m.writeExport=async()=>{};
 await m.refresh('b');
 const old=m.data.sources.b.nodes[0];
 await m.configure({id:'b',url:webshareListURL,enabled:true,intervalMinutes:1440});
 await m.refresh('b');
 const next=m.data.sources.b;
 assert.equal(next.error,null);
 assert.equal(next.pendingURL,false);
 assert.equal(next.nodes[0].key,old.key);
 assert.equal(next.nodes[0].configVersion,old.configVersion);
 assert.equal(next.nodes[0].config.type,'socks5');
 await m.refresh('b');
 assert.match(m.data.sources.b.status,/HTTP 403/);
 assert.deepEqual(m.data.sources.b.nodes,next.nodes);
 bound='elsewhere';await m.refresh('b');
 assert.equal(m.data.sources.b.error,'SUBSCRIPTION_WEBSHARE_AUTH');
 assert.equal(calls,2);
 assert.ok(!JSON.stringify(m.data).includes(key));
 assert.ok(!JSON.stringify(m.report()).includes(key));
});
