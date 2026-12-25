import {check,passes,exitSource,MiB} from './quality-model.mjs';
import {identity} from './quality-store.mjs';
import {loadCandidates,measure} from './quality-probe.mjs';

const minutes=60000;
const dueAt=(t,last)=>last?last.started+t.minutes*minutes:0;
const poolId='@pool';
const scheduled=c=>[...c.tasks,{id:poolId,name:'监控池自动测速',enabled:c.pool.enabled,
  minutes:c.pool.minutes,scope:'all',targets:[],from:'',steps:[{type:'online'},{type:'speed',min:0}]}];
function ordered(tasks){
  const result=[];
  function visit(t){
    if(result.includes(t))return;
    if(t.from)visit(tasks.find(v=>v.id===t.from));
    result.push(t);
  }
  tasks.forEach(visit);
  return result;
}

export class QualityService{
  constructor(store,reports,{coordinator,clock=Date.now,sources=()=>[],catalog=async()=>[],rules=()=>null,sample=measure,candidates=scope=>loadCandidates(reports,scope)}={}){
    Object.assign(this,{store,coordinator,clock,sample,candidates,rules,sources,catalog});
  }
  start(){
    this.timer=setInterval(()=>this.tick(),30000);
    this.timer.unref();this.tick();
  }
  async close(){
    clearInterval(this.timer);this.closed=true;
    this.controller?.abort();
    await this.running?.catch(()=>{});
    this.coordinator?.close();
    this.store.close();
  }
  tick(){
    if(this.running||this.closed)return;
    try{
      this.store.register(this.sources(),this.clock());
      const {config}=this.store.settings();
      // Prefer the most overdue root, but first refresh any due ancestors.
      const due=new Map(ordered(scheduled(config)).filter(t=>t.enabled)
        .map(t=>[t,dueAt(t,this.store.latest(t.id))]).filter(([,at])=>at<=this.clock()));
      let t=[...due.keys()].sort((a,b)=>due.get(a)-due.get(b))[0];
      while(t?.from){
        const parent=config.tasks.find(v=>v.id===t.from);
        if(!due.has(parent))break;
        t=parent;
      }
      if(t)this.run(t,t.id===poolId?{...config,perRun:config.pool.perRun}:config);
    }catch{this.error='SCHEDULER_ERROR';}
  }
  status(known){
    const {config,revision}=this.store.settings(),now=this.clock();
    const head=this.store.db.prepare('SELECT id,status FROM runs ORDER BY id DESC LIMIT 1').get();
    const stamp=(head?head.id+'-'+head.status:'empty')+'-'+(this.rules()?.revision??0);
    if(known===stamp)return {now,revision,stamp,current:this.current,error:this.error,used:this.store.used(now)};
    return {now,revision,stamp,...this.store.status(now),current:this.current,error:this.error,
      schedule:scheduled(config).map(t=>({id:t.id,next:t.enabled?dueAt(t,this.store.latest(t.id)):null}))};
  }
  async read(url){
    const q=url.searchParams,view=q.get('view'),days=Number(q.get('days')??7);
    if(view==='status')return this.status(q.get('known'));
    if(view==='history'){
      const id=q.get('id'),version=q.get('version');
      check(typeof id==='string'&&typeof version==='string');
      const nodes=await this.candidates(id.startsWith('chain:')?'chain':'ordinary');
      const node=nodes.find(n=>n.id===id&&n.configVersion===version);
      return this.store.history(id,version,days,this.clock(),this.store.settings().config,node,this.rules()?.quality,q.has('policy')?Number(q.get('policy')):undefined);
    }
    check(!view);
    const [nodes,known]=await Promise.all([this.candidates('all'),this.catalog().catch(()=>[])]);
    const sources=new Map();
    for(const n of nodes){
      const back=n.kind==='chain',id=exitSource(n);
      if(id)sources.set(id,{id,kind:back?'back':'front',name:back?'后置来源':n.sourceName??'普通来源'});
    }
    for(const {id,name,kind} of [...this.sources(),...known])sources.set(id,{id,name,kind});
    const {config}=this.store.settings();
    return {...this.status(),config,sources:[...sources.values()],nodes:this.store.ranking(nodes,days,this.clock(),config,this.rules()?.quality)};
  }
  action(input){
    if(input?.action==='cancel'){
      check(this.current&&input.run===this.current.id,'CHANGED');
      this.controller.abort();
    }else{
      check(!this.running&&!this.closed,'BUSY');
      if(input?.action==='save')this.store.save(input.config,input.revision,this.clock());
      else{
        this.store.register(this.sources(),this.clock());
        const {config,revision}=this.store.settings();
        check(input?.revision===revision,'CHANGED');
        if(input.action==='measure'){
          // One-shot picks are immutable identities. Never turn a stale selection
          // into a whole-pool task or disturb a saved task's schedule or outputs.
          const {scope,targets}=input;
          check(['ordinary','chain'].includes(scope)&&Array.isArray(targets)&&targets.length>0&&
            targets.length<=config.perRun&&new Set(targets).size===targets.length&&
            targets.every(k=>typeof k==='string'&&k.startsWith(scope+':')&&/^(ordinary|chain):[\w-]{1,128}@[\w-]{1,128}$/.test(k)),
            'INVALID_SELECTION');
          this.run({id:'@manual',name:scope==='ordinary'?'普通节点即时测速':'链式组合即时测速',
            scope,targets:targets.map(k=>k.split('@')[0]),versions:new Set(targets),from:'',
            steps:[{type:'online'},{type:'speed',min:0}]},config);
        }else{
          const t=config.tasks.find(v=>v.id===input.id);
          check(input.action==='run'&&t);
          this.run(t,config);
        }
      }
    }
    return this.status();
  }
  run(t,c){
    check(!this.running&&!this.closed,'BUSY');
    const id=this.store.begin(t,c,this.clock());
    this.current={id,task:t.id,name:t.name,stage:'loading',completed:0,total:0};
    this.controller=new AbortController();this.error=null;
    this.running=this.execute(id,t,c,this.controller.signal)
      .catch(()=>{this.error='STORAGE_ERROR';})
      .finally(()=>{this.running=null;this.current=null;this.controller=null;});
    return this.running;
  }
  async execute(id,t,c,signal){
    const steps=[];
    let input=0,passed=[],status='ok';
    try{
      let upstream=null;
      if(t.from){
        const source=c.tasks.find(v=>v.id===t.from),last=this.store.latest(t.from);
        check(last?.status==='ok'&&last.signature===this.store.signature(c,source)&&
          this.clock()-last.ended<=source.minutes*minutes,'UPSTREAM');
        upstream=new Set(last.passed);
      }
      const pool=await this.candidates(t.scope);
      let nodes=pool.filter(n=>!n.excluded&&(!t.versions||t.versions.has(identity(n)))&&(t.scope==='all'||n.kind===t.scope)&&
        (!t.targets.length||t.targets.includes(n.id))&&(!upstream||upstream.has(identity(n))));
      input=nodes.length;
      if(t.versions)check(input===t.versions.size,'TARGET_CHANGED');
      for(const s of t.steps){
        signal.throwIfAborted();
        const step={type:s.type,input:nodes.length,output:0};
        this.current.stage=s.type;
        if(s.type==='history'){
          // Use only completed runs. This step never starts another download.
          const summaries=new Map(this.store.ranking(nodes,s.days,this.clock(),c)
            .filter(n=>!n.archived).map(n=>[identity(n),n]));
          nodes=nodes.map(n=>({...n,download:summaries.get(identity(n))}));
        }
        if(s.type==='speed'){
          nodes=await this.speed(id,nodes,c,signal,step,t.id===poolId);
        }
        nodes=nodes.filter(n=>passes(s,n));
        step.output=nodes.length;
        steps.push(step);
      }
      signal.throwIfAborted();
      passed=nodes.map(identity);
    }catch(e){status=signal.aborted?'CANCELLED':e.qualityCode??'TASK_ERROR';}
    this.store.end(id,status,input,steps,passed,this.clock());
  }
  async speed(id,nodes,c,signal,step,pool){
    const now=this.clock();
    const distinct=new Map(nodes.filter(n=>n.online&&n.configVersion).map(n=>[n.id,n]));
    const available=[...distinct.values()].map(n=>({n,last:this.store.last(n)}));
    const eligible=available.filter(v=>v.last==null||now-v.last>=15*minutes);
    step.cooldown=available.length-eligible.length;
    // Interleave the two pools on cold start so the "chain:" prefix cannot
    // postpone all ordinary nodes for several hours. Older samples win.
    if(pool){
      const counts={ordinary:0,chain:0};
      for(const entry of eligible)entry.order=counts[entry.n.kind]++;
    }
    const queue=eligible.sort((a,b)=>(a.last??0)-(b.last??0)||(pool?a.order-b.order:0)||a.n.id.localeCompare(b.n.id))
      .slice(0,c.perRun);
    this.current.total=queue.length;
    const results=[];
    step.tested=0;step.budget=0;step.failures={};
    const worker=async()=>{
      while(queue.length&&!signal.aborted){
        const {n}=queue.shift();
        // Wait outside the traffic reservation and the measured sample.
        const release=await this.coordinator?.acquire(n.nodeKeys?.[0]??n.frontKey??n.key,signal,3);
        try{
          const ticket=this.store.reserve(id,n,c,this.clock());
          // A sibling may still refund a short read. Leave work for that worker.
          if(!ticket){queue.unshift({n});return;}
          let r;
          try{r=await this.sample(n,{...c,url:this.store.endpoint(ticket)},signal);}
          catch{r={reason:'PROBE_ERROR',bytes:Math.floor(c.sampleMiB*MiB)};}
          this.store.finish(ticket,r);
          if(r.mbps==null)step.failures[r.reason]=(step.failures[r.reason]??0)+1;
          else results.push({...n,mbps:r.mbps});
          this.current.completed=++step.tested;
        }finally{release?.();}
      }
    };
    // Never release the scheduler while a sibling still owns a core or reservation.
    const settled=await Promise.allSettled(Array.from({length:Math.min(c.concurrency,queue.length)},worker));
    step.budget=queue.length;
    check(settled.every(r=>r.status==='fulfilled'),'STORAGE_ERROR');
    return results;
  }
}

export async function qualityRequest(service,req,url,send,invalidate){
  const reply=(status,value)=>send(status,JSON.stringify(value),{'Content-Type':'application/json; charset=utf-8'});
  if(!service)return reply(503,{error:'QUALITY_UNAVAILABLE'});
  try{
    if(req.method==='GET')return reply(200,await service.read(url));
    if(req.method!=='POST')return reply(405,{error:'METHOD_NOT_ALLOWED'});
    if(req.headers['content-type']!=='application/json'||req.headers['x-rotation-control']!=='1')
      return reply(403,{error:'SAME_ORIGIN_JSON_REQUIRED'});
    req.setEncoding('utf8');let body='';
    for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>262144)return reply(413,{error:'TOO_LARGE'});}
    let input;
    try{input=JSON.parse(body);}catch{return reply(400,{error:'INVALID_JSON'});}
    const result=service.action(input);
    if(input.action==='save')invalidate?.();
    return reply(200,result);
  }catch(e){
    const code=e.qualityCode;
    return reply(!code?503:['BUSY','CHANGED'].includes(code)?409:400,{error:code??'QUALITY_UNAVAILABLE'});
  }
}
