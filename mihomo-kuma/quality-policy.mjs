import {addresses,cloudflare,ovh,sites} from './quality-model.mjs';

// Names are only used to seed a new source. All subsequent lookups use stable IDs.
export function presets(config,sources){
  const known=new Set(config.overrides.map(o=>o.id));
  const added=[];
  for(const {id,name,kind} of sources){
    if(kind!=='front'||known.has(id))continue;
    const key=name?.trim().toLowerCase();
    if(!['ssone','魔戒','edge_tunnel'].includes(key))continue;
    known.add(id);
    added.push({id,inherit:false,...(key==='edge_tunnel'?sites(ovh):sites(cloudflare,ovh))});
  }
  return added;
}

// Only the actual request sequence and measurement limits define a new cohort.
// Keep an immutable snapshot even for A -> B -> A. Every sample references the
// snapshot in force at reservation, avoiding ambiguous millisecond boundaries.
export function snapshot(c){
  const urls=addresses(c);
  const overrides=c.overrides.filter(o=>!o.inherit).map(o=>[o.id,addresses(o)])
    .filter(([,local])=>JSON.stringify(local)!==JSON.stringify(urls))
    .sort(([a],[b])=>a.localeCompare(b));
  return JSON.stringify({seconds:c.seconds,sampleMiB:c.sampleMiB,urls,overrides});
}
export function recordPolicy(db,c,at){
  const body=snapshot(c);
  const last=db.prepare('SELECT body,at FROM download_policies ORDER BY version DESC LIMIT 1').get();
  if(last?.body!==body)db.prepare('INSERT INTO download_policies(at,body) VALUES(?,?)')
    .run(Math.max(last?.at??0,at),body);
}

export function policies(db,until){
  const entries=db.prepare('SELECT * FROM download_policies WHERE at<=? ORDER BY version').all(until)
    .map(({version,at,body})=>{
      const {seconds,sampleMiB,urls,overrides}=JSON.parse(body);
      return {version,at,seconds,sampleMiB,urls,local:new Map(overrides)};
    });
  const cache=new Map();
  return id=>{
    if(cache.has(id))return cache.get(id);
    const changes=[];
    let previous;
    for(const {version,at,seconds,sampleMiB,urls,local} of entries){
      const active=local.get(id)??urls;
      const key=JSON.stringify([seconds,sampleMiB,active]);
      if(key!==previous)changes.push({version,at,seconds,sampleMiB,urls:active});
      previous=key;
    }
    cache.set(id,changes);
    return changes;
  };
}
