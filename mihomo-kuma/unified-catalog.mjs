import {SourceCatalog,configHash,isolatedConfig} from './source-catalog.mjs';
import {readProbeKernel} from './probe-choice.mjs';
import {fail} from './core.mjs';
import {libraryVault} from './subscription-manager.mjs';
export function ordinaryConfig(source,nodes){
 return isolatedConfig({...source.doc,proxies:[...nodes].sort((a,b)=>a.key.localeCompare(b.key)).map(n=>({...n.config,name:'n-'+n.key})),'proxy-groups':[]});
}
export class UnifiedCatalog extends SourceCatalog{
 constructor(options){super(options);this.library=options.library??libraryVault(options.root);this.revision=-1;}
 async init(){return this;}
 async setProbeInterface(route) {
  if (this.probeInterface?.key === route.key) return;
  await this.close();
  this.probeInterface = route;
  this.revision = -1;
 }
 async sync(){
  // Pin the engine for this entire round and its associated exit checks.
  // Switching engines never changes a source hash, node key or config version.
  const kernel=await readProbeKernel(this.root);
  if(kernel!==this.kernel){
   await this.close();
   this.kernel=kernel;
   this.revision=-1;
  }
  let data;try{data=await this.library.read();}catch{if(this.revision<0)throw fail('LIBRARY_UNAVAILABLE');return this.live();}
  if(!data?.sources)throw fail('LIBRARY_UNAVAILABLE');
  if(data.revision===this.revision){for(const [id,entry] of Object.entries(this.entries))if(this.state().sources[id]?.enabled)await this.ensureCore(id,entry);return this.live();}
  // A multi-source refresh may fail after some instances were replaced.
  // Do not serve a mixed revision if the next vault read also fails.
  this.revision=-1;
  const updates=[];
  for(const s of Object.values(data.sources).filter(s=>s.kind==='front')){
   const nodes=s.nodes.filter(n=>!n.migrationOnly);if(!nodes.length||!s.enabled){updates.push({s,nodes:[]});continue;}
   const doc=ordinaryConfig(s,nodes);
   const entry={doc,hash:configHash(doc),files:[],name:s.name};
   try{await this.ensureCore(s.id,entry);this.entries[s.id]=entry;updates.push({s,nodes});}catch(e){
    if(e.geoCode==='core_binary')throw fail('PROBE_BINARY_INVALID');
    if(e.safeCode==='PROBE_INTERFACE_UNVERIFIED'||this.kernel==='concord')throw e;
    updates.push({s,error:'LIBRARY_CORE_UNAVAILABLE'});
   }
  }
  this.store.transaction(()=>{
   const state=this.state();state.pool??=data.pool;state.version=2;state.checkedAt=Date.now();state.error=null;
   for(const {s,nodes,error} of updates){if(error){state.sources[s.id]={...(state.sources[s.id]??{id:s.id,name:s.name,enabled:s.enabled,count:0}),error,status:'stale'};continue;}state.sources[s.id]={id:s.id,name:s.name,enabled:s.enabled,status:'synced',error:null,subscriptionStatus:s.status,subscriptionError:s.error??null,count:nodes.length,checkedAt:s.lastAttemptAt,lastSuccessAt:s.lastSuccessAt,hash:s.hash};
    const current=new Set();for(const row of nodes){const {config,chainConfig,...n}=row;const old=state.nodes[n.key];current.add(n.key);
     if(old&&old.configVersion!==n.configVersion){this.store.event('config_change',Date.now(),n.key);state.versions.push({key:n.key,from:old.configVersion,to:n.configVersion,at:Date.now()});}
     state.nodes[n.key]={...n,present:true,entryAddress:config.server,entryPort:config.port,coreName:'n-'+n.key};
    }for(const n of Object.values(state.nodes))if(n.sourceId===s.id&&!current.has(n.key))n.present=false;
   }this.store.meta('sources',state);
  });this.revision=updates.some(u=>u.error)?-1:data.revision;
  for(const {s,nodes}of updates)if(nodes&&!nodes.length){await this.cores.get(s.id)?.core.close();this.cores.delete(s.id);delete this.entries[s.id];}
  return this.live();
 }
 live(){const s=this.state();return {profile:s.pool,multiSource:true,kernel:this.kernel,version:[...this.cores.values()].map(c=>c.core.version).join(','),nodes:Object.values(s.nodes).filter(n=>n.present&&s.sources[n.sourceId]?.enabled).map(n=>({...n,id:this.cores.get(n.sourceId)?.nodes.find(p=>p.name===n.coreName)?.id}))};}
 getFor(node){const get=super.getFor(node);return (route,...args)=>get(route.replace('/proxies/'+encodeURIComponent(node.name),'/proxies/'+encodeURIComponent(node.coreName)),...args);}
 async guard(node){const s=this.state(),n=s.nodes[node.key];if(!n?.present||!s.sources[n.sourceId]?.enabled||n.configVersion!==node.configVersion)throw Error('config_changed');}
}
