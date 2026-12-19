import fs from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {ROOT} from './local.mjs';

export async function connectivityReport(url,{root=path.join(ROOT,'../proxy-sync/runtime'),now=Date.now()}={}){
  const id=url.searchParams.get('id');
  if(id!==null&&!/^[1-9]\d{0,8}$/.test(id))throw Error('INVALID_FILTER');
  let status;
  try{status=JSON.parse(await fs.readFile(path.join(root,'status.json'),'utf8'));}
  catch(e){if(e.code==='ENOENT')return {available:false,targets:[],history:[]};throw e;}
  const stale=!Number.isFinite(status.at)||now-status.at>70000||status.at>now+5000;
  const targets=status.targets.map(t=>({...t,stale:stale||t.stale||now>t.nextAt+70000}));
  let history=[];
  if(id!==null){
    const db=new DatabaseSync(path.join(root,'connectivity.sqlite'),{readOnly:true,timeout:5000});
    try{history=db.prepare('SELECT at,body FROM checks WHERE monitor_id=? ORDER BY at DESC,id DESC LIMIT 120').all(Number(id)).map(r=>({at:r.at,...JSON.parse(r.body)}));}finally{db.close();}
  }
  return {available:true,stale,at:status.at,targets,history};
}
