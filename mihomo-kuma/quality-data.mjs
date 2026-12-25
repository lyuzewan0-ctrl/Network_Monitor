import {classify,defaults,validate,addresses,stats,exitSource} from './quality-model.mjs';
import {policies} from './quality-policy.mjs';
import {versionsFor} from './observation-policy.mjs';

const table=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
export function readSettings(db){
  const {revision,body,pool}=db.prepare(
    'SELECT revision,s.body,p.body AS pool FROM settings s JOIN pool_schedule p USING(id)').get();
  const options=table(db,'download_options')?db.prepare('SELECT body FROM download_options WHERE id=1').get():null;
  const local=table(db,'source_options')?db.prepare('SELECT body FROM source_options WHERE id=1').get():null;
  return {revision,config:validate({overrides:JSON.parse(local?.body??'[]'),endpoints:[],cross:false,zeroFailures:true,...JSON.parse(body),
    pool:JSON.parse(pool),...JSON.parse(options?.body??'{}')})};
}

// A read-only snapshot, shared by reports, scheduling history and policy decisions.
// Include earlier members of runs straddling the window for attribution only.
export function downloads(db,start,now){
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if(version>1)throw Error('NEWER_SCHEMA');
  const full=!!version,meta=table(db,'sample_details');
  const settings=full?readSettings(db):{revision:null,config:defaults()};
  const versioned=table(db,'download_policies');
  const changes=versioned?policies(db,now):()=>[];
  const rows=full?db.prepare(`SELECT s.*${versioned?',p.version AS policy,p.source AS exitId':''}${meta?',d.endpoint,d.observation,d.detail':''},r.status AS runStatus
    FROM samples s LEFT JOIN runs r ON r.id=s.run
    ${meta?'LEFT JOIN sample_details d ON s.id=d.sample':''}
    ${versioned?'LEFT JOIN sample_policy p ON s.id=p.sample':''}
    WHERE s.id IN (SELECT id FROM samples WHERE at BETWEEN ? AND ?
      UNION ALL SELECT id FROM samples WHERE run IN (SELECT run FROM samples WHERE at BETWEEN ? AND ?) AND at<?)
    ORDER BY s.at,s.id`).all(start,now,start,now,start)
    :db.prepare('SELECT target,version,at,mbps FROM samples WHERE at BETWEEN ? AND ? ORDER BY at').all(start,now);
  classify(rows);
  for(const r of rows)if(r.runStatus==='running'){r.outcome='invalid';r.basis='pending';}
  const groups=Map.groupBy(rows.filter(r=>r.at>=start),r=>r.target);
  function timeline(target,n){
    const source=exitSource(n)??groups.get(target)?.findLast(r=>r.exitId)?.exitId;
    return changes(source);
  }
  function forNode(target,n,from=start,until=now,legacy=false,all=false){
    const history=timeline(target,n);
    const current=history.findLast(p=>p.at<=until);
    const allowed=new Set(legacy?[n.configVersion]:versionsFor(n));
    return (groups.get(target)??[]).filter(r=>r.at>=from&&r.at<=until&&allowed.has(r.version)&&
      (all||!current||r.at>=current.at&&(r.policy??1)>=current.version)&&
      (legacy||!r.observation||!n.observationVersion||r.observation===n.observationVersion))
      .map(r=>({...r,policy:history.findLast(p=>p.version<=(r.policy??1))?.version??1,inherited:r.version!==n.configVersion}));
  }
  const allPolicies=(target,n)=>forNode(target,n,start,now,false,true);
  return {...settings,groups,forNode,allPolicies,timeline,full};
}

export function addressStats(rows,c,score){
  return [...Map.groupBy(rows,r=>r.endpoint??r.host??'')].map(([address,group])=>({
    address,hostOnly:!group[0].endpoint,...stats(group,c,score)
  }));
}

// Diagnostic field for custom rules. Built-in ranking accepts partial circuits.
export function balanced(rows,c){
  if(!c.cross)return true;
  const counts=new Map(addresses(c).map(url=>[url,0]));
  for(const r of rows){
    if(r.outcome==='invalid')continue;
    if(!counts.has(r.endpoint))return false;
    counts.set(r.endpoint,counts.get(r.endpoint)+1);
  }
  const min=Math.min(...counts.values());
  return min>0&&Math.max(...counts.values())-min<=1;
}
