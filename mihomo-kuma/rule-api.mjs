import path from 'node:path';
import {readBook,saveBook,versions} from './rule-store.mjs';
import {schema,validateBook} from './rule-model.mjs';
import {ruleReport} from './rule-reports.mjs';

export async function ruleRequest(store,req,url,send,readReport,invalidate){
  const json=(data,status=200)=>send(status,JSON.stringify(data),{'Content-Type':'application/json; charset=utf-8'});
  const location=store.db.location();
  const report=options=>readReport?readReport('rules',options):
    ruleReport(store,location&&path.join(path.dirname(location),'chain.sqlite'),options);
  const catalog=()=>({schema,book:readBook(store),history:versions(store)});
  try{
    if(req.method==='GET'){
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
    if(input.action==='simulate'){
      const {book,pool,at}=input;
      validateBook(book);
      if(!['ordinary','chain'].includes(pool)||at!=null&&!Number.isSafeInteger(at))throw Error('INVALID_RULES');
      return json(await report({book,pool,at}));
    }
    saveBook(store,input);invalidate();
    return json(catalog());
  }catch(e){
    const code=e instanceof SyntaxError?'INVALID_RULES':e.message;
    if(code==='RULES_CHANGED')return json({error:code},409);
    if(['RULE_FORMULA','INVALID_RULES','CONFIRM_AUTO','REVIEW_NOT_FOUND'].includes(code))return json({error:code},400);
    return json({error:'RULES_UNAVAILABLE'},503);
  }
}
