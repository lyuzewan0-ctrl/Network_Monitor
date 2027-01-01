// Registered by the desktop host before the local dashboard is parsed.
// The original web app owns the DOM, actions, selection and data refresh.
function desktopAppearance(css,dark) {
  const skin=new CSSStyleSheet();
  skin.replaceSync(css);
  document.adoptedStyleSheets=[...document.adoptedStyleSheets,skin];
  function initialize(){
    document.documentElement.classList.add('nm-desktop');
    document.documentElement.classList.toggle('nm-dark',dark);
  }
  if(document.documentElement)initialize();
  else {
    const watch=new MutationObserver(()=>{if(document.documentElement){watch.disconnect();initialize();}});
    watch.observe(document,{childList:true});
  }
  // Adapt older hard-coded panel colors, including the editors inside dialogs.
  // Leave transparency, chart series and user-selected tag colors alone.
  const legacy=[];
  function collect(rules){
    for(const rule of rules){
      if(rule instanceof CSSMediaRule && matchMedia(rule.conditionText).matches)collect(rule.cssRules);
      if(!(rule instanceof CSSStyleRule))continue;
      const declarations=[];
      for(const name of ['background-color','color','border-color']){
        const match=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(rule.style.getPropertyValue(name));
        if(!match)continue;
        const [r,g,b]=match.slice(1).map(Number);
        const brightness=(r*3+g*6+b)/10;
        let value;
        if(name==='background-color'){
          if(brightness<190)continue;
          value=brightness>251?'var(--surface)':'var(--nm-raised)';
          if(b-r>16)value='var(--accent-soft)';
          if(r-b>20)value='var(--nm-warn-bg)';
          if(g-r>12&&b<g)value='var(--nm-ok-bg)';
          if(r-g>10&&b>=g-6)value='var(--nm-error-bg)';
        }else if(name==='border-color'){
          if(brightness<125)continue;
          value='var(--border)';
        }else{
          if(brightness>=185)continue;
          value=brightness<66?'var(--nm-text)':'var(--muted)';
          if(b-r>60)value='var(--accent)';
          if(g-r>50&&g>b)value='var(--nm-ok)';
          if(r-g>28)value=g-b>40?'var(--nm-warn)':'var(--nm-error)';
        }
        declarations.push(name+':'+value);
      }
      if(declarations.length)legacy.push(':where(.nm-dark) :is('+rule.selectorText+'){'+declarations.join(';')+'}');
    }
  }
  addEventListener('DOMContentLoaded',()=>{
    document.documentElement.classList.add('nm-ready');
    for(const sheet of document.styleSheets){
      if(sheet.href && new URL(sheet.href).origin===location.origin)collect(sheet.cssRules);
    }
    const adapted=new CSSStyleSheet();
    adapted.replaceSync(legacy.join('\n'));
    document.adoptedStyleSheets=[adapted,...document.adoptedStyleSheets];
    const tools=document.querySelector('.app-header .header-tools');
    let heading=document.querySelector('main > :is(.titlebar,.page-heading,.heading)');
    if(!heading && document.querySelector('main > h1')){
      const title=document.querySelector('main > h1');
      heading=document.createElement('div');heading.className='titlebar';
      title.before(heading);heading.append(title);
    }
    if(tools && heading){
      heading.classList.add('nm-heading');
      heading.append(tools);
      const picker=tools.querySelector('#language');
      const panel=tools.querySelector('#app-menu .menu-panel');
      if(picker && panel)panel.prepend(picker);
    }
    const toolbar=document.querySelector('.monitor-toolbar');
    if(toolbar){
      for(const item of toolbar.querySelectorAll(':scope > details > summary, .toolbar-actions > details > summary, #pool-manage, #settings')){
        item.title=item.textContent;
      }
      const table=document.querySelector('#table-wrap');
      if(table){
        const fit=()=>{
          const top=table.getBoundingClientRect().top+scrollY;
          table.style.maxHeight=Math.max(224,innerHeight-top-12)+'px';
        };
        const resize=new ResizeObserver(fit);
        for(const element of document.querySelectorAll('.nm-heading,.command,.selectionbar,#quality-strip,#message,#error,#subscription-comparison'))resize.observe(element);
        addEventListener('resize',fit);fit();
      }
    }
  },{once:true});
}
