import {DatabaseSync} from 'node:sqlite';
import {defaultBook,engine,validateBook} from './rule-model.mjs';

// Only the Web process saves policies. Chain readers use the same ordinary
// store as the manual exclusion policy. A missing row uses the system defaults.
export function readBook(store){
  if(store.readRuleBook)return store.readRuleBook();
  let db;
  try{
    if(store.exclusionFile)db=new DatabaseSync(store.exclusionFile,{readOnly:true,timeout:1500});
    const raw=(db??store.db).prepare("SELECT value FROM meta WHERE key='ruleBook'").get()?.value;
    return raw?validateBook(JSON.parse(raw)):defaultBook();
  }finally{db?.close();}
}
export function currentRules(store){return engine(readBook(store));}
export function versions(store){
  return (store.meta('ruleVersions')??[]).map(({at,book})=>({at,revision:book.revision,name:book.plans.find(p=>p.id===book.active).name}));
}
export function saveBook(store,input,now=Date.now()){
  return store.transaction(()=>{
    const old=readBook(store);
    if(input.revision!==old.revision)throw Error('RULES_CHANGED');
    const history=store.meta('ruleVersions')??[];
    let next;
    switch(input.action){
      case 'reset':next=defaultBook();break;
      case 'rollback':next=structuredClone(history.find(v=>v.book.revision===input.to)?.book);break;
      case 'save':next=input.book;break;
      default:throw Error('INVALID_RULES');
    }
    if(!next)throw Error('INVALID_RULES');
    validateBook(next);
    const plan=next.plans.find(p=>p.id===next.active);
    if(plan.enabled&&([plan.ordinary,plan.chain].some(c=>c.mode==='auto')||plan.rules.some(r=>r.enabled&&r.run?.mode==='auto'))&&input.confirmAuto!==true)throw Error('CONFIRM_AUTO');
    const book={...next,revision:old.revision+1};
    store.meta('ruleVersions',[{at:now,book:store.meta('ruleBook')??old},...history].slice(0,20));
    store.meta('ruleBook',book);
    if(store.meta('ruleRequests'))store.meta('ruleRequests',{});
    return book;
  });
}
