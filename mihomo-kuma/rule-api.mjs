import path from 'node:path';
import {readBook,saveBook,versions} from './rule-store.mjs';
import {schema,validateBook,engine,pools} from './rule-model.mjs';
import {ruleReport} from './rule-reports.mjs';

export async function ruleRequest(store,req,url,send,readReport,invalidate){
  const json=(data,status=200)=>send(status,JSON.stringify(data),{'Content-Type':'application/json; charset=utf-8'});
  const location=store.db.location();
  const report=options=>readReport?readReport('rules',options):
    ruleReport(store,location&&path.join(path.dirname(location),'chain.sqlite'),options);
  const catalog=()=>{
    const s=store.meta('rotation');
    return {schema,book:readBook(store),history:versions(store),basic:{period:s?.period,enabled:s?.enabled}};
  };
  try{
    if(req.method==='GET'){
      const forecast=url.searchParams.get('forecast');
      if(forecast){
        const review=await report({pool:forecast,builtin:true,book:readBook(store)});
        if(!review)return json(null);
        const {mode,next,due,count,capacity,settings,note,hold,error,selected,checks}=review;
        return json({mode,next,due,count,capacity,settings,note,hold,error,
          rows:selected.map(key=>checks.find(n=>n.key===key))});
      }
      const pool=url.searchParams.get('history');
      return json(pool?await report({pool,history:true}):catalog());
    }
    if(req.method!=='POST')return json({error:'METHOD_NOT_ALLOWED'},405);
    if(req.headers['content-type']!=='application/json'||req.headers['x-rotation-control']!=='1')return json({error:'SAME_ORIGIN_JSON_REQUIRED'},403);
    const chunks=[];let size=0;
    for await(const chunk of req){
      if((size+=chunk.length)>131072)return json({error:'TOO_LARGE'},413);
      chunks.push(chunk);
    }
    const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!input||Array.isArray(input)||typeof input!=='object')return json({error:'INVALID_RULES'},400);
    if(input.action==='validate'){
      validateBook(input.book);
      return json({book:input.book,version:schema.version});
    }
    if(input.action==='execute'){
      const result=store.transaction(()=>{
        const book=readBook(store),{pool,id}=input;
        if(input.revision!==book.revision)throw Error('RULES_CHANGED');
        if(input.confirmAuto!==true)throw Error('CONFIRM_AUTO');
        if(!pools.includes(pool)||!engine(book).jobs.some(r=>r.id===id&&r.run.mode==='auto'&&r.run.trigger==='manual'&&['all',pool].includes(r.scope)))throw Error('INVALID_RULES');
        const requests=store.meta('ruleRequests')??{},at=Date.now();
        if(requests[pool]?.at>at-60000)throw Error('REQUEST_BUSY');
        requests[pool]={id,at,revision:book.revision};
        store.meta('ruleRequests',requests);
        return {queued:true,at};
      });
      return json(result,202);
    }
    if(input.action==='simulate'){
      const {book,pool,at}=input;
      validateBook(book);
      if(!['ordinary','chain'].includes(pool)||at!=null&&!Number.isSafeInteger(at))throw Error('INVALID_RULES');
      const {indices,compare}=input;
      if(indices!=null&&(!Array.isArray(indices)||!indices.length||indices.length>48||
        indices.some(i=>!Number.isInteger(i)||!book.plans.find(p=>p.id===book.active).rules[i])))throw Error('INVALID_RULES');
      if(compare!=null&&!book.plans.some(p=>p.id===compare))throw Error('INVALID_RULES');
      return json(await report({book,pool,at,indices,compare}));
    }
    saveBook(store,input);invalidate();
    return json(catalog());
  }catch(e){
    const code=e instanceof SyntaxError?'INVALID_RULES':e.message;
    if(code==='RULES_CHANGED'||code==='REQUEST_BUSY')return json({error:code},409);
    if(['RULE_FORMULA','INVALID_RULES','CONFIRM_AUTO','REVIEW_NOT_FOUND'].includes(code))return json({error:code},400);
    return json({error:'RULES_UNAVAILABLE'},503);
  }
}
