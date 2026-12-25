import {reportLabel,importName,profileTitle} from '../stability-web/report-labels.mjs';
import {msg,locale,translateMarkup} from '../stability-web/i18n.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {ordinaryEditor} from '../stability-web/ordinary-editor.mjs';
import {ExportManager} from '../export-manager.mjs';
import {fixture,now} from './export-fixture.mjs';

const read=name=>fs.readFile(new URL('../stability-web/'+name,import.meta.url),'utf8');
const html=translateMarkup(await read('export.html')),script=await read('export.js');

// Exercise the page's event handlers and real manager without a browser profile,
// OS clipboard, listener, disk vault or a connection to a running service.
async function openPage(target,{legacy=false,missingPins=false,fresh=false,ordinary=false,recent=false,funnel=false,profile=''}={}){
 const ids=new Map(),calls=[],listeners={},links=[],labels=[];
 class Element{
  constructor(){this.options=[];this.children=[];this.value='';this.textContent='';this.disabled=false;}
  set id(value){ids.set(value,this);}
  get valueAsNumber(){return Number(this.value);}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;this.options=[];}
  add(e){this.options.push(e);}
  setAttribute(name,value){this[name]=value;}
  addEventListener(event,fn){const prior=this['on'+event];this['on'+event]=prior?()=>{prior();fn();}:fn;}
  checkValidity(){return true;}
  querySelector(){return {};}
  closest(){return this.label??{};}
  click(){}
  focus(){}
  select(){}
  reportValidity(){return true;}
 }
 for(const [tag,id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)){
  assert.ok(!ids.has(id),'duplicate '+id);
  const el=new Element();el.id=id;el.type=tag.match(/type="([^"]+)"/)?.[1];
 }
 const $=id=>ids.get(id);
 $('probeKernel').add({});
 for(const [,policy,id] of html.matchAll(/data-policy="([^"]+)"[^>]*>[^<]*<\w+ id="([^"]+)"/g)){
  const label={dataset:{policy}};$(id).label=label;labels.push(label);
 }
 const document={getElementById:$,createElement:()=>new Element(),createTextNode:String,
  querySelectorAll:q=>q==='input,select,button'?[...ids.values()]:q==='[data-policy]'?labels:[]};
 const {data,evidence}=fixture();
 const manager=await new ExportManager('.',{
  target:legacy?'mihomo':target,ordinary,library:()=>data,evidence:()=>evidence,clock:()=>now,
  vault:{read:async()=>({}),write:async()=>{}},validate:async()=>{},publish:async()=>{}
 }).init();
 // Exercise existing saved settings separately from a first visit.
 if(ordinary)evidence.ordinary=[{key:'f1',active:true,rankingEligible:true,samples:100,riskScore:1,configVersion:'v1',effectiveRegion:'US'}];
 else if(!fresh)await manager.draft({settings:{guided:false,routingMode:target==='concord'?'per-back':'fixed-paths'}});
 else {
  evidence.chain.ranking.targets[0].rankingEligible=true;
  evidence.chain.settings.preferences={enabled:true,groups:[{key:'b1',pinned:true,locked:[]}]};
 }
 if(recent){
  if(ordinary){evidence.lastRotationAt=now;evidence.ordinary[0].enteredAt=now;}
  else evidence.chain.batch.targets[0].awaitingRotation=true;
 }
 if(missingPins)await manager.draft({settings:{...manager.current(),pinFronts:['f1','missing-front'],pinBacks:['missing-back']}});
 const namedId='1234567890abcdef12345678';
 let profileName='手机';
 const state=()=>{
  const s=manager.status();
  if(!legacy){
   s.profileId=profile;
   s.profiles=[{id:'',name:'默认订阅'},{id:namedId,name:profileName}];
  }
  if(legacy){delete s.target;delete s.automation;delete s.settings.policy;delete s.settings.target;}
  else s.probe={kernel:'mihomo',defaultKernel:'mihomo',override:null};
  return s;
 };
 const fetch=async(url,options)=>{
  const body=options?.body&&JSON.parse(options.body);
  calls.push({url,body,keepalive:options?.keepalive});
  let result;
  if(url.startsWith('/api/chain?'))return {ok:true,json:async()=>({settings:{preferences:{enabled:true,items:[{key:'b1'}]}},focus:{plan:[{key:'b2',kind:'client'},{key:'b3',kind:'explore'}]}})};
  switch(url.split('/').at(-1)){
   case 'export-state':result=state();break;
   case 'publication-state':result={target,ordinary,ready:!!manager.publishedLast,links:{local:target,funnel:funnel?'public-fixture':null}};break;
   case 'publication-reset':result={};break;
   case 'export-profiles':
    if(body.action==='rename')profileName=body.name;
    result={id:body.action==='delete'?'':namedId};break;
   case 'export-publish':await manager.generate(body.token,body.confirm,body);result={published:true};break;
   case 'export-preview':result=(await manager.prepare()).public;break;
   case 'export-draft':result=await manager.draft(body);break;
   case 'export':await manager.generate(body.token,body.confirm);break;
   case 'export-automation':result=await manager.configureAutomation(body);break;
   case 'export-run':await manager.run();result=state();break;
   case 'export-rollback':result=await manager.rollback();break;
   case 'probe-kernel':result={kernel:body.kernel,override:body.kernel,defaultKernel:'mihomo'};break;
   default:throw Error(url);
  }
  return {ok:true,json:async()=>result,blob:async()=>new Blob()};
 };
 const context={msg,locale,reportLabel,importName,profileTitle,document,Node:Element,Option:class{constructor(text,value){Object.assign(this,{text,value});}},
  ordinaryEditor,URLSearchParams,URL:{createObjectURL:()=>'blob:fixture',revokeObjectURL(){}},structuredClone,
  setTimeout(){},clearTimeout(){},setInterval(){},clearInterval(){},confirm:()=>true,
  window:{addEventListener:(event,fn)=>listeners[event]=fn},location:{search:'?target='+target+(ordinary?'&kind=ordinary':'')+(profile?'&profile='+profile:''),assign:url=>links.push(url),replace:()=>{}},
  navigator:{clipboard:{writeText:async text=>links.push(text)}},fetch};
 await vm.runInNewContext('(async()=>{'+script.slice(script.indexOf('const $=')).replace("const {ordinaryEditor}=await import('./ordinary-editor.mjs');",'')+`
  try{
   for(const id of ['rankDetails','pins','legacyOverrides'])$(id).open=true;
   await start();await refreshPublication();await preview({saveDraft:false});
   $('generate').onclick=async()=>{
    await publish();
    if(showingResult){
     showingResult=false;
     await refreshState(true,true);await refreshPublication();
    }
   };
   window.leave=leave;
  }catch(e){fail(e);}
 })()`,context);
 return {$,calls,listeners,links,manager,leave:context.window.leave};
}

test('editing an ordinary named subscription keeps reads and writes off the default',async()=>{
 const id='1234567890abcdef12345678';
 const {$,calls}=await openPage('concord',{ordinary:true,profile:id});
 const path='/api/subscriptions/ordinary/concord/profiles/'+id+'/';
 assert.equal($('publishedDownload').href,path+'export-download');
 await $('preview').onclick();
 await $('resetToken').onclick();
 assert.ok(calls.every(c=>c.url.startsWith(path)));
 const missing=await openPage('mihomo',{profile:'invalid'});
 assert.equal(missing.calls.length,0);
 assert.match(missing.$('error').textContent,/找不到/);
});

test('public copy and rotation are only offered for a configured Funnel',async()=>{
 const disabled=await openPage('mihomo');
 assert.equal(disabled.$('copyFunnel').hidden,true);
 assert.equal(disabled.$('resetFunnel').hidden,true);
 const {$,calls,links}=await openPage('concord',{funnel:true});
 assert.equal($('copyFunnel').hidden,false);
 assert.equal($('copyFunnel').disabled,true);
 await $('generate').onclick();
 assert.equal($('copyFunnel').disabled,false);
 await $('copyFunnel').onclick();
 assert.deepEqual(links,['public-fixture']);
 await $('resetFunnel').onclick();
 await $('resetToken').onclick();
 assert.deepEqual(calls.filter(c=>c.url.endsWith('/concord/publication-reset')).map(c=>c.body.scope),['funnel','private']);
});

test('template controls follow the selected template without resetting hidden draft choices',async()=>{
 const {$,manager}=await openPage('mihomo');
 assert.equal($('templateOptions').hidden,true);
 assert.equal($('allowExternal').checked,false);
 $('templateId').value='example';
 $('templateId').oninput();
 assert.equal($('templateOptions').hidden,false);
 assert.equal($('inheritSummary').textContent,'全部继承');
 $('inherit-dns').checked=false;
 $('inherit-dns').oninput();
 assert.match($('inheritSummary').textContent,/已自定义 6\/7/);
 await $('generate').onclick();assert.ok($('error').textContent);assert.equal(manager.publishedLast,null);
 $('templateId').value='';
 $('templateId').oninput();
 assert.equal($('templateOptions').hidden,true);
 await $('preview').onclick();
 assert.equal(manager.current().inherit.dns,false);
 $('resetInherit').onclick();
 await $('preview').onclick();
 assert.ok(Object.values(manager.current().inherit).every(Boolean));
 assert.equal(manager.current().allowExternal,false);
 assert.equal(manager.publishedLast,null);
});

test('missing pins stay blocked with readable positions and recoverable member identifiers',async()=>{
 const {$,manager}=await openPage('mihomo',{missingPins:true});
 function labels(el){return [el.textContent,...(el.children??[]).flatMap(labels)].filter(Boolean);}
 const preview=labels($('previewBody')).join(' ');
 assert.match(preview,/固定前置”第 2 项/);
 assert.match(preview,/固定后置”第 1 项/);
 assert.doesNotMatch(preview,/missing-front|missing-back/);
 assert.equal(preview.match(/缺少订阅成员/g)?.length,2);
 assert.ok(labels($('overrides')).includes('missing-front'));
 await $('generate').onclick();assert.ok($('error').textContent);assert.equal(manager.publishedLast,null);
 assert.deepEqual(manager.current().pinFronts,['f1','missing-front']);
});

test('Concord page refuses a server that returns unscoped Mihomo settings',async()=>{
 const {$,calls,listeners}=await openPage('concord',{legacy:true});
 listeners.pagehide();
 assert.match($('error').textContent,/重启/);
 assert.deepEqual(calls.map(c=>c.url),['/api/subscriptions/concord/export-state']);
});

test('Mihomo keeps legacy previews, exposes four strategies and isolates draft saves on target switch',async()=>{
 const old=await openPage('mihomo',{legacy:true});
 assert.equal(old.$('error').textContent,'');assert.equal(old.$('automation').hidden,true);
 const {$,calls,links,leave}=await openPage('mihomo');
 assert.equal($('error').textContent,'');
 assert.deepEqual($('policy-type').options.map(o=>o.value),['select','fallback','url-test','load-balance']);
 $('routingMode').value='per-back';$('routingMode').oninput();
 await leave('/chain-export?target=concord');
 assert.equal(calls.at(-1).url,'/api/subscriptions/export-draft');
 assert.equal(calls.at(-1).body.target,'mihomo');
 assert.equal(calls.at(-1).body.settings.routingMode,'per-back');
 assert.deepEqual(links,['/chain-export?target=concord']);
});

test('per-back overrides retain their own checks while the global strategy is manual',async()=>{
 const {$,manager}=await openPage('concord');
 function descendants(node){return [node,...(node.children??[]).flatMap(descendants)];}
 $('policy-type').value='select';$('policy-type').oninput();
 assert.equal($('policy-url').label.hidden,true);
 const first=descendants($('policyOverrides')).find(el=>el['aria-label']==='后置 b1 的策略');
 first.value='smart';first.onchange();
 assert.equal($('policy-url').label.hidden,false);
 assert.equal($('policy-tolerance').label.hidden,false);
 $('policy-tolerance').value='133';$('policy-tolerance').oninput();
 await $('preview').onclick();
 assert.equal($('error').textContent,'');
 assert.equal(manager.current().policy.tolerance,133);
 assert.equal(manager.current().policy.overrides.b1,'smart');
 assert.equal(manager.current().policy.type,'select');
 assert.equal(descendants($('previewBody')).filter(el=>el.className==='weight active').length,4);
});

test('Concord Smart UI can publish, schedule, rerun and roll back without changing probe selection',async()=>{
 const {$,calls,manager,links,listeners}=await openPage('concord');
 assert.equal($('error').textContent,'');
 assert.equal($('policy-type').value,'smart');
 assert.equal($('vergeImport').hidden,true);
 assert.equal($('autoApply').disabled,true);
 assert.equal($('probeKernel').value,'default');
 await $('generate').onclick();
 assert.equal($('error').textContent,'');
 assert.equal($('autoApply').disabled,false);
 await $('copyLocal').onclick();assert.deepEqual(links,['concord']);
 $('autoEnabled').checked=true;$('autoInterval').value='11';$('verifiedSnapshot').checked=true;await $('autoApply').onclick();
 assert.equal(manager.automation().intervalMinutes,11);
 assert.equal(manager.automation().verifiedSnapshot,true);
 await $('autoRun').onclick();assert.equal(manager.automation().result,'unchanged');
 $('policy-type').value='load-balance';$('policy-type').oninput();
 assert.equal($('policy-strategy').label.hidden,false);
 await $('preview').onclick();await $('generate').onclick();
 assert.equal($('rollback').disabled,false);
 await $('rollback').onclick();assert.equal($('autoEnabled').checked,false);
 assert.equal($('policy-type').value,'smart');
 assert.equal($('probeKernel').value,'default');
 $('probeKernel').value='concord';await $('probeApply').onclick();
 assert.match($('probeSummary').textContent,/Concord/);
 $('policy-minWeight').value='0.4';$('policy-minWeight').oninput();listeners.pagehide();
 assert.equal(calls.at(-1).keepalive,true);
 assert.equal(calls.at(-1).body.settings.policy.minWeight,0.4);
 assert.ok(calls.every(c=>c.url.startsWith('/api/subscriptions/concord/')&&(!c.body||c.body.target==='concord')));
});

test('import copies manual and followed exits, excluding discovery seats, and persists per-exit rules only to draft',async()=>{
 const {$,manager}=await openPage('concord');
 await $('usePreferences').onclick();
 assert.equal($('independent').checked,true);
 assert.equal($('pathOptions').hidden,false);
 function descendants(node){return [node,...(node.children??[]).flatMap(descendants)];}
 const options=descendants($('policyOverrides'));
 const limit=options.find(el=>el['aria-label']==='后置 b1 的前置上限');
 const by=options.find(el=>el['aria-label']==='后置 b1 的优选依据');
 limit.value='3';by.value='latency';by.onchange();
 await $('preview').onclick();
 const settings=manager.current();
 assert.equal(settings.independent,true);assert.equal(settings.backLimit,2);
 assert.deepEqual([...settings.pinBacks],['b1','b2']);
 assert.equal(settings.pathRules.b1.limit,3);assert.equal(settings.pathRules.b1.by,'latency');
 assert.equal(manager.publishedLast,null);
 await $('generate').onclick();assert.ok($('error').textContent);assert.equal(manager.publishedLast,null);
});

test('group preview shows removed paths and edits only the selected export limit',async()=>{
 const {$,manager}=await openPage('concord');
 const walk=n=>[n,...(n.children??[]).flatMap(walk)];
 await $('generate').onclick();
 const before=manager.publishedLast;
 await $('usePreferences').onclick();await $('preview').onclick();
 const rows=walk($('previewBody'));
 assert.ok(rows.includes('预计移除'));
 const plus=rows.find(n=>n['aria-label']==='后置 b1 增加导出名额');
 const limit=manager.current().perBackLimit;
 await plus.onclick();await $('preview').onclick();
 assert.equal(manager.current().pathRules.b1.limit,limit+1);
 assert.equal(manager.current().pathRules.b2,undefined);
 assert.equal(manager.publishedLast,before);
});

test('new grouped editor uses live pins and switches modes without publishing or showing unrelated limits',async()=>{
 const {$,manager}=await openPage('mihomo',{fresh:true});
 const walk=n=>[n,...(n.children??[]).flatMap(walk)];
 assert.equal($('error').textContent,'');
 assert.equal($('chooseGrouped')['aria-pressed'],'true');
 assert.equal($('legacyLimits').hidden,true);
 assert.equal($('guide').hidden,false);
 assert.equal(manager.state.draft,undefined);
 assert.match($('recipeCount').textContent,/1 条组合/);
 $('groupScope').value='pinned';$('groupScope').onchange();
 const plus=walk($('exitEditor')).find(n=>n['aria-label']==='后置 b1 增加导出名额');
 await plus.onclick();await $('preview').onclick();
 assert.equal(manager.current().pathRules.b1.limit,6);
 assert.equal(manager.current().groupScope,'pinned');
 assert.deepEqual([...manager.current().pinBacks],[]);
 $('chooseFree').onclick();$('freeFront').value='3';$('freeFront').oninput();
 $('freeBack').value='2';$('freeBack').oninput();
 assert.match($('recipeCount').textContent,/6 条组合/);
 await $('preview').onclick();
 assert.equal($('error').textContent,'');
 assert.equal(manager.current().routingMode,'free');
 assert.equal($('groupDefault').hidden,true);
 $('choosePairs').onclick();
 await walk($('exitEditor')).find(n=>n.className==='recipe-name').onclick();
 const box=walk($('exitEditor')).find(n=>n['aria-label']==='指定 前置 f1 → 后置 b1');
 box.checked=true;box.onchange();await $('preview').onclick();
 assert.equal($('error').textContent,'');
 assert.deepEqual([...manager.current().fixedPairs],['f1::b1']);
 assert.equal($('generate').disabled,false);
 assert.equal(manager.publishedLast,null);
});
test('existing settings are retained until switching explicitly',async()=>{
 const {$,manager}=await openPage('concord');
 assert.equal($('legacyRecipe').hidden,false);
 assert.equal(manager.current().guided,false);
 $('chooseGrouped').onclick();
 await $('preview').onclick();
 assert.equal(manager.current().guided,true);
 assert.equal(manager.current().independent,true);
 await $('generate').onclick();assert.ok($('error').textContent);assert.equal(manager.publishedLast,null);
 assert.equal(manager.publishedLast,null);
});

test('ordinary editor scopes target changes, node checkboxes, limits and optional groups to its own API',async()=>{
 const {$,calls,links,manager,leave}=await openPage('mihomo',{ordinary:true});
 const walk=n=>[n,...(n.children??[]).flatMap(walk)];
 assert.equal($('error').textContent,'');
 assert.match($('recipeCount').textContent,/1 个节点/);
 assert.equal($('pins').hidden,true);
 $('ordinaryLimit').value='2';$('ordinaryLimit').oninput();
 $('globalGroup').checked=false;$('globalGroup').onchange();
 await $('preview').onclick();
 assert.equal(manager.current().regionLimit,2);assert.equal(manager.current().globalGroup,false);
 $('chooseFree').onclick();$('ordinarySort').value='speed';$('ordinarySort').onchange();
 await $('preview').onclick();
 assert.equal(manager.current().selectionMode,'global');assert.equal(manager.current().by,'speed');
 $('choosePairs').onclick();$('ordinarySearch').value='f1';$('ordinarySearch').oninput();
 const box=walk($('exitEditor')).find(n=>n['aria-label']==='指定 前置 f1');
 box.checked=true;box.onchange();await $('preview').onclick();
 assert.deepEqual([...manager.current().manualNodes],['f1']);
 assert.equal($('generate').disabled,false);
 assert.equal(manager.publishedLast,null);
 await leave('/chain-export?target=concord&kind=ordinary');
 assert.equal(links.at(-1),'/chain-export?target=concord&kind=ordinary');
 assert.ok(calls.every(c=>c.url.startsWith('/api/subscriptions/ordinary/')));
});

test('recent admission opt-in follows the selection mode and saves only on the current draft',async()=>{
 for(const ordinary of [true,false]){
  const {$,manager}=await openPage('mihomo',{ordinary,fresh:true,recent:true});
  const option=$('allowNewAdmissions');
  assert.equal($('admissionOptions').hidden,false);
  assert.equal(option.checked,false);
  await $('generate').onclick();assert.ok($('error').textContent);assert.equal(manager.publishedLast,null);
  option.checked=true;option.oninput();
  await $('preview').onclick();
  assert.equal(manager.current().allowNewAdmissions,true);
  assert.equal($('generate').disabled,false);
  $('choosePairs').onclick();
  assert.equal($('admissionOptions').hidden,true);
  $('chooseFree').onclick();
  assert.equal($('admissionOptions').hidden,!ordinary);
  $('chooseGrouped').onclick();
  assert.equal($('admissionOptions').hidden,false);
  assert.equal(option.checked,true);
  assert.equal(manager.publishedLast,null);
 }
});
