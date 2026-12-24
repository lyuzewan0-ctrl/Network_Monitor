import {config} from '../network-monitor.config.cjs';
import http from 'node:http';
export function subscriptionTimeout(route){return ['settings','export','export-preview','export-publish','export-draft','export-rollback','export-run','export-automation','export-profiles','export-template'].includes(route.split('?')[0].split('/').at(-1))?120000:20000;}
export function subscriptionRequest(route,input){return new Promise((resolve,reject)=>{
 const body=input===undefined?null:JSON.stringify(input);
 const req=http.request({host:'127.0.0.1',port:config.ports.subscriptions,path:route,method:body?'POST':'GET',agent:false,headers:{'X-Subscription-Control':'1','Content-Type':'application/json',...(body?{'Content-Length':Buffer.byteLength(body)}:{})}},res=>{
  const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>32*1024*1024)req.destroy();else chunks.push(b);});res.on('error',()=>reject(Error('SUBSCRIPTION_SERVICE_UNAVAILABLE')));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks),type:res.headers['content-type'],format:res.headers['x-export-format']}));
 });req.setTimeout(subscriptionTimeout(route),()=>req.destroy(Error('SUBSCRIPTION_REQUEST_TIMEOUT')));req.on('error',error=>reject(Error(error.message==='SUBSCRIPTION_REQUEST_TIMEOUT'?'EXPORT_REQUEST_TIMEOUT':'SUBSCRIPTION_SERVICE_UNAVAILABLE')));req.end(body);
 });}
