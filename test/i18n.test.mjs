import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {parse} from 'acorn';
import {languages,resolveLanguage,translator,translateMarkup} from '../mihomo-kuma/stability-web/i18n.mjs';
import {categoryCode,evaluate,facts} from '../mihomo-kuma/stability-web/node-filter.mjs';
import {wireValues} from '../mihomo-kuma/stability-web/legacy-filter.mjs';
import {alertText} from '../proxy-sync/monitor-notifications.mjs';

const web=new URL('../mihomo-kuma/stability-web/',import.meta.url);
const read=name=>readFileSync(new URL(name,web),'utf8');
const base=languages.en.translation;
const args=text=>[...text.matchAll(/\{\{(\w+)\}\}/g)].map(m=>m[1]).sort();
const han=/\p{Script=Han}/u;
const parseModule=text=>parse(text,{ecmaVersion:'latest',sourceType:'module',locations:true});
test('resource keys, placeholders, duplicated keys, native overlay and script coverage',()=>{
  for(const [id,{translation:data}] of Object.entries(languages)){
    assert.deepEqual(Object.keys(data).sort(),Object.keys(base).sort());
    const properties=parseModule(read(id+'.mjs')).body[0].declaration.properties;
    assert.equal(properties.length,Object.keys(data).length,'duplicate key in '+id);
    for(const [key,value] of Object.entries(data)){
      assert.ok(value && /^[\w.-]+$/.test(key),key);
      assert.deepEqual(args(value),args(base[key]),key);
      if(id==='en')assert.doesNotMatch(value,han,key);
    }
  }
  const native=new Set();
  for(const row of read('../../flclash/native/labels.txt').trim().split(/\r?\n/)){
    const [key,zh,en]=row.split('|');
    assert.ok(zh&&en&&!native.has(key),key);
    assert.deepEqual(args(zh),args(en));assert.doesNotMatch(en,han);
    native.add(key);
  }
  for(const file of ['network_monitor','monitor_sources','monitor_optimize','monitor_api','preview']){
    const dart=read('../../flclash/native/'+file+'.dart');
    for(const [,key] of dart.matchAll(/\.nm([A-Z]\w*)/g))assert.ok(native.has(key),file+' '+key);
  }
});
test('dashboard keys, parameter bindings, markup and unlocalized UI strings',()=>{
  const errors=[];
  function check(key,at){if(!Object.hasOwn(base,key))errors.push(at+' unknown '+key);}
  for(const file of readdirSync(web)){
    if(!/\.(?:m?js|html|css)$/.test(file)||Object.keys(languages).some(id=>file===id+'.mjs')||file==='legacy-filter.mjs')continue;
    const text=read(file);
    if(!file.endsWith('js')){
      for(const [,key] of text.matchAll(/\[\[([^\]]+)\]\]/g))check(key,file);
      if(han.test(text.replace(/<!--.*?-->|\/\*.*?\*\//gs,'')))errors.push(file+' hardcoded text');
      if(file.endsWith('.html')){
        const visible=text.replace(/<!--.*?-->|<[^>]*>|\[\[.*?\]\]/gs,' ');
        for(const line of visible.match(/[A-Za-z]{3,}(?: +[A-Za-z]{3,})+/g)??[])
          if(!/Network Monitor|NETWORK MONITOR|Concord +Mihomo|Clash|DNS|Mbps|HTTP|Geo|IP|JSON|TCP|UDP|GEO|TLS/.test(line))errors.push(file+' '+line);
      }
      continue;
    }
    function visit(n){
      if(!n||typeof n!=='object')return;
      const at=file+':'+n.loc?.start.line;
      if(['Literal','TemplateElement'].includes(n.type)){
        const value=n.type==='Literal'?n.value:n.value.cooked;
        if(typeof value==='string'&&han.test(value)&&!(file==='i18n.mjs'&&value==='简体中文'))errors.push(at+' hardcoded text');
      }
      if(n.type==='CallExpression' && n.callee.name==='msg'){
        const [key,options]=n.arguments;
        if(key.type==='Literal'){
          check(key.value,at);
          if(base[key.value]&&args(base[key.value]).length){
            const actual=options?.properties?.map(p=>p.key?.name).sort();
            if(!actual||args(base[key.value]).some(a=>!actual.includes(a)))errors.push(at+' missing arguments '+key.value);
          }
        }else if(!['report-labels.mjs','i18n.mjs'].includes(file))errors.push(at+' unchecked dynamic key');
      }
      if(n.type==='AssignmentExpression'&&['textContent','innerText','title','placeholder'].includes(n.left.property?.name)
          &&typeof n.right.value==='string'&&/[a-z]{3,} [a-z]{3,}/i.test(n.right.value))errors.push(at+' literal UI text');
      for(const [k,v] of Object.entries(n))if(k!=='loc')visit(v);
    }
    visit(parseModule(text));
  }
  assert.deepEqual(errors,[]);
});
test('negotiation, legacy IDs, notification isolation and interpolation safety',()=>{
  assert.equal(resolveLanguage('auto',['bad_tag','zh-Hant-TW']),'zh-CN');
  assert.equal(resolveLanguage('auto',['fr','en-GB']),'en');
  assert.equal(resolveLanguage('zh-CN',['en']),'zh-CN');
  assert.equal(resolveLanguage('constructor',[]),'en');
  assert.equal(translateMarkup('[[presentation.success]]'),languages['zh-CN'].translation['presentation.success']);
  const name='{{name}} [[export.nodes]] 节点';
  assert.equal(alertText({language:'en'},name,true).message,name+' is back online.');
  assert.equal(alertText({language:'zh-CN'},name,false).message,name+' 连接失败。');
  assert.equal(translator('en')('alerts.downTitle'),'Site unreachable');
  for(const [key,values] of Object.entries(wireValues))for(const [id,legacy] of Object.entries(values)){
    assert.equal(categoryCode(key,legacy),id);
    for(const value of [id,legacy])assert.equal(evaluate({conditions:[{key,values:[value]}]},{[key]:id}),true);
  }
  const row={source:'在线',riskScore:2.45,rankingEligible:true,online:true,download:{count:0,tests:3}};
  const before=facts(row);
  translator('en')('presentation.success');
  assert.deepEqual(facts(row),before);
  assert.equal(before.ranked,'ranked');assert.equal(before.source,'在线');
  assert.equal(evaluate({conditions:[{key:'source',values:['up']}]},before),false);
});
