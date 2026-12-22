// Pure batch decisions. Keep every row's tags separate from the input snapshot.
export const triggers={update:'数据更新',monitor:'监测完成',speed:'测速完成',interval:'固定间隔',daily:'每天',weekly:'每周',
  before:'轮换前',entry:'选择轮入候选',export:'导出前',select:'自动优选前',manual:'手动执行'};
export const events=['monitor','speed','interval','daily','weekly','manual'];
export const timing={rotate:events,record:events,tag:['update'],preferEntry:['entry'],blockEntry:['entry'],
  preferExport:['export'],blockExport:['export'],preferSelect:['select'],blockSelect:['select']};
export const options={mode:'preview',trigger:'update',hours:0,every:24,time:'09:00',weekday:1,sort:'',direction:'desc',
  take:0,percent:false,limit:0,priority:0,cooldown:0};
export const relative=['percentile','deltaMean','deltaMedian'];
const compare=(a,b)=>a<b?-1:a>b?1:0;
const empty={};
function relativeFacts(rows,key){
  const sorted=rows.map(x=>x[key]).filter(Number.isFinite).sort((a,b)=>a-b),n=sorted.length;
  if(!n)return;
  const mean=sorted.reduce((s,x)=>s+x,0)/n,median=(sorted[(n-1)>>1]+sorted[n>>1])/2;
  const first=new Map();
  sorted.forEach((v,i)=>{if(!first.has(v))first.set(v,i);});
  for(const x of rows)if(first.has(x[key]))Object.assign(x,{
    percentile:n===1?.5:first.get(x[key])/(n-1),deltaMean:x[key]-mean,deltaMedian:x[key]-median});
}
function resolve(flags){
  if(flags.protect){delete flags.preferExit;flags.holdQuality=true;flags.holdEarly=true;flags.holdExplore=true;}
  if(flags.holdQuality)delete flags.preferQuality;
  if(flags.blockEntry)delete flags.preferEntry;
  if(flags.blockExport)delete flags.preferExport;
  if(flags.blockSelect)delete flags.preferSelect;
}
export function evaluator({rules,risk,scores,actions}){
  return function batch(pool,rows,{facts=()=>empty,preview=false,jobs=[],now=Date.now(),explain=false}={}){
    const windows=new Map(),out=rows.map(r=>({baseRisk:r.baseRisk??r.riskScore,ruleTags:[],ruleHits:[],ruleFlags:{}}));
    function window(hours){
      if(windows.has(hours))return windows.get(hours);
      const list=rows.map((r,i)=>{
        const d=out[i],x={...r,...facts(i,hours),tags:d.ruleTags,region:r.effectiveRegion??r.region};
        x.coverage=x.coverage?.ratio??x.coverage;
        x.riskScore=hours&&Object.hasOwn(facts(i,hours),'riskScore')?x.riskScore:d.baseRisk;
        if(risk&&x.riskScore!=null){
          const value=risk(x);
          if(value==null||value<0||value>1e9){if(!hours)d.ruleHits.push('公式无有效结果，使用系统评分');}
          else x.riskScore=value;
        }
        if(!hours)d.riskScore=x.riskScore;
        for(const score of scores)x[score.name]=score.fn(x);
        if(!hours&&scores.length)d.ruleScores=Object.fromEntries(scores.map(s=>[s.name,x[s.name]]));
        return x;
      });
      windows.set(hours,list);return list;
    }
    window(0);
    const active=rules.filter(r=>['all',pool].includes(r.scope)&&(preview||r.run.mode==='auto'));
    const sorted=active.sort((a,b)=>b.run.priority-a.run.priority);
    for(const phase of ['tag','flag','job'])for(const r of sorted){
      const {action,run:o}=r;
      if((action==='tag'?'tag':events.includes(o.trigger)?'job':'flag')!==phase)continue;
      if(phase==='job'&&!jobs.includes(r.id))continue;
      const env=window(o.hours).map(x=>({...x}));
      if(o.sort)relativeFacts(env,o.sort);
      const matches=[];
      for(const [i,x] of env.entries()){
        const hit=r.test(x)===true,valid=!o.sort||Number.isFinite(x[o.sort]);
        if(hit&&valid)matches.push(i);
        if(explain){
          const fields={};
          function collect(n){
            if(n.items)n.items.forEach(collect);
            else fields[n.field]=n.field==='tag'?[...x.tags]:x[n.field]??null;
          }
          collect(r.when);
          (out[i].trace??=[]).push({name:r.name,order:r.order,fields,hit,missingSort:hit&&!valid});
        }
      }
      if(o.sort)matches.sort((a,b)=>(o.direction==='asc'?1:-1)*compare(env[a][o.sort],env[b][o.sort])||
        compare(String(rows[a].key),String(rows[b].key)));
      const take=!o.take?matches.length:o.percent?Math.ceil(matches.length*o.take/100):o.take;
      let used=0;
      for(const [index,i] of matches.entries()){
        const d=out[i],x=env[i],trace=explain?d.trace.at(-1):null;
        if(trace)Object.assign(trace,{rank:index+1,value:o.sort?x[o.sort]:null});
        let reason=index>=take?'选取范围外':o.limit&&used>=o.limit?'达到动作上限':null;
        if(!reason&&action==='rotate'){
          const row=rows[i];
          reason=d.ruleFlags.protect||d.ruleFlags.holdQuality?'规则保护':row.pinned?'固定保护':
            row.eligible===false||row.exclusionActive||row.qualityHold?'观察、排除或恢复保护':
            x.cooldownHours>0?'冷却中':d.exchange?'更高优先级或同级先列规则已选中':
            r.speed&&x.balanced===0?'地址采样不均衡':null;
        }
        if(reason){if(trace)trace.reason=reason;continue;}
        used++;
        if(action==='tag'){
          if(!d.ruleTags.includes(r.tag))d.ruleTags.push(r.tag);
        }else if(action==='rotate'){
          d.exchange={id:r.id,name:r.name,priority:o.priority,rank:index+1,order:r.order,cooldown:o.cooldown,hours:o.hours};
        }else if(action!=='record'){
          d.ruleFlags[action]=true;
          if(o.sort||o.priority)(d.ruleOrder??={})[action]??=[-o.priority,r.order,index];
        }
        d.ruleHits.push(r.name+' · '+actions[action]+(action==='tag'?' '+r.tag:''));
        if(trace)trace.selected=true;
      }
    }
    for(const d of out){
      resolve(d.ruleFlags);
      if(d.trace)for(const t of d.trace){
        const r=rules.find(rule=>rule.order===t.order);
        if(t.selected&&r.action.startsWith('prefer')&&!d.ruleFlags[r.action]){
          t.reason='保护或禁止优先';t.selected=false;
        }
      }
    }
    return out;
  };
}
export function compareAction(a,b,action){
  const x=a.ruleOrder?.[action]??[0,Infinity,Infinity],y=b.ruleOrder?.[action]??[0,Infinity,Infinity];
  return compare(x[0],y[0])||compare(x[1],y[1])||compare(x[2],y[2]);
}
