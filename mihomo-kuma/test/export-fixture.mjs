import {digest} from '../core.mjs';
export const now=1792400000000;
export function fixture(){
 const node=(key,sourceId)=>({key,sourceId,name:(key.startsWith('f')?'前置 ':'后置 ')+key,configVersion:'v1',present:true,config:{name:key,type:'http',server:'127.0.0.1',port:19000,password:'fixture-private',username:'fixture'}});
 const data={sources:{s:{id:'s',name:'示例前置来源',kind:'front',enabled:true,nodes:['f1','f2','f3','f4'].map(k=>node(k,'s'))},b:{id:'b',name:'示例后置来源',kind:'back',enabled:true,nodes:['b1','b2','b3'].map(k=>node(k,'b'))}}};
 const key=digest(['chain-link-v1','s','f1','b','b1']),version=digest(['v1','v1']);
 const target={key,frontKey:'f1',backKey:'b1',configVersion:version};
 const proof={key,version,verified:true,ip:'192.0.2.1',at:now-1000,regionLookup:{nodeKey:key,configVersion:version,ip:'192.0.2.1',region:'US',queriedAt:now-1000}};
 const evidence={ordinary:[{key:'f2',active:true,coverage:{ratio:1},riskScore:1,samples:100},{key:'f3',active:false,coverage:{ratio:1},riskScore:0,samples:100}],chain:{batch:{targets:[target]},ranking:{targets:[{...target,coverage:{ratio:.9},riskScore:20,samples:60}]},settings:{exitEveryMs:21600000},exits:[proof]}};
 return {data,evidence};
}
export function template(){return {id:'s',name:'完整模板',updatedAt:now,hash:'fixture',doc:{proxies:[{name:'原始节点',type:'http',server:'127.0.0.1',port:19000}], 'proxy-providers':{all:{type:'http',url:'https://example.test/private-token'}},'proxy-groups':[{name:'业务',type:'select',proxies:['日本','原始节点','GLOBAL','DIRECT']},{name:'日本',type:'url-test',proxies:['原始节点'],url:'https://example.test/204',interval:300},{name:'美国',type:'select',use:['all'],'include-all':true}],rules:['DOMAIN,example.test,业务','RULE-SET,local,美国','SUB-RULE,(NETWORK,TCP),child','MATCH,业务'],'sub-rules':{child:['DOMAIN,sub.test,业务','MATCH,DIRECT']},'rule-providers':{local:{type:'inline',behavior:'classical',payload:['DOMAIN,local.test']}},dns:{enable:true,listen:'127.0.0.1:1053',nameserver:['https://dns.example.test/dns-query#原始节点'],'nameserver-policy':{'rule-set:local':'223.5.5.5'}},hosts:{'example.test':'192.0.2.1'},ipv6:true,sniffer:{enable:true},'tcp-concurrent':true,'mixed-port':9999,'allow-lan':true,'external-controller':'0.0.0.0:9999',secret:'source-private',tun:{enable:true},unknown:'sensitive'}};}
