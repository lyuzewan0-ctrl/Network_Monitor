const byId=id=>document.getElementById(id);
const stages={
  CHECK:['检查运行环境','Checking runtime'], DOWNLOAD:['正在下载并验证 Concord','Downloading and verifying Concord'],
  NETWORK:['没有可用网卡，请连接网络后重试','Connect a network adapter and retry'],
  VAULT:['无法访问加密库，请使用原账户','Vault unavailable. Use the original account'],
  KERNEL:['内核校验未通过，请检查文件及来源','Check kernel integrity and source'],
  PORT:['端口被占用，请检查已有服务','Port conflict. Check existing services'],
  SUBSCRIPTIONS:['订阅服务','Subscriptions'],ORDINARY:['普通采集','Monitoring'],WEB:['本机看板','Dashboard'],
  CHAIN:['链式监控','Chain monitoring'],CONNECTIVITY:['系统网络','Connectivity'],
  OFFLINE:['等待原后台启动','Waiting for existing services'],STOPPED:['后台已停止','Background stopped'],
  CONFLICT:['无法唯一确认服务身份','Cannot identify a unique service'],EXIT:['后台意外退出','Unexpected shutdown']
};
const send=key=>window.chrome.webview.postMessage(key);
document.querySelectorAll('button').forEach(button=>button.onclick=()=>send(button.id));
document.querySelectorAll('select').forEach(select=>select.onchange=()=>send(select.value));
window.chrome.webview.addEventListener('message',({data:s})=>{
  const zh=s.lang==='zh-CN', t=(a,b)=>zh?a:b;
  const text=(id,a,b)=>{const el=byId(id),value=t(a,b);if(el.textContent!==value)el.textContent=value;};
  document.documentElement.lang=s.lang;
  document.documentElement.classList.toggle('nm-dark',s.dark);
  document.querySelector('main').hidden=false;
  const code=s.phase.replace(/^ERROR /,'');
  const stage=stages[code]?.[zh?0:1]??code;
  const error=s.phase.startsWith('ERROR');
  text('title',s.first?'欢迎使用 Network Monitor':'控制中心',s.first?'Welcome to Network Monitor':'Control center');
  const status=s.online?t('已连接到本机服务','Connected to this PC'):s.busy?t('正在连接…','Connecting…'):stage;
  text('state',status,status);
  byId('status-mark').style.display=s.online?'':'none';
  const address=s.online?s.origin.replace('http://',''):error?t('请检查服务后重试','Check the service and retry'):t('本机监控','Local monitoring');
  text('address',address,address);
  byId('open').hidden=!s.online;
  text('open','在浏览器中打开 ↗','Open in browser ↗');
  text('dashboard','打开看板','Dashboard');text('add','添加订阅','Add subscription');
  for(const id of ['dashboard','add'])byId(id).classList.toggle('primary',id===(s.first&&!s.external?'add':'dashboard'));
  byId('guide').hidden=!s.first;
  if(s.external)text('guide','已识别原有后台。看板、浏览器和 FlClash 共享订阅和历史，无需重新添加。','Your existing service shares subscriptions and history with the browser and FlClash.');
  else text('guide','添加普通 / 前置 HTTPS 订阅，启用并保存后打开看板。默认开启测速和出口 IP 核验，按流量计费时请先检查监控设置。','Add an HTTPS front subscription, enable it, then open the dashboard. Review speed tests and exit IP checks on metered networks.');
  text('preferences','个性化与启动','Personalization and startup');
  text('appearance','应用主题','App theme');text('system','使用系统设置','Use system setting');text('light','浅色','Light');text('dark','深色','Dark');
  text('languageName','显示语言','Display language');
  byId('theme').value=s.theme;byId('language').value=s.lang;
  text('launch','登录时启动','Start at sign-in');
  text('tip','关闭窗口后可从系统托盘重新打开。','Reopen the window from the system tray.');
  for(const id of ['login','chain']){
    byId(id).setAttribute('aria-checked',String(s[id]));
    text(id,s[id]?'开':'关',s[id]?'On':'Off');
  }
  text('services','服务与数据','Services and data');
  text('mode',s.external?'现有后台服务':'后台服务',s.external?'Existing services':'Background services');
  if(s.external)text('detail','由原启动器管理。退出客户端后监控继续运行。','Managed by the original launcher. Monitoring continues after you quit.');
  else text('detail',error?'检查网络、磁盘空间和文件权限后再修复。':'停止服务会暂停采集和订阅发布。',error?'Check network access, disk space and permissions before repair.':'Stopping pauses monitoring and publication.');
  text('diagnose','诊断','Diagnose');text('repair',s.external?'重新连接':s.host?'重启并修复':'启动并检查',s.external?'Reconnect':s.host?'Restart & repair':'Start & check');
  text('stop','停止','Stop');
  text('chainName','链式监控','Chain monitoring');text('chainNote','需要前置和后置来源。','Requires front and back subscriptions.');
  text('data',s.external?'数据目录':'备份与恢复',s.external?'Data folder':'Backup and recovery');
  if(s.external)text('policy','使用原部署的备份流程。卸载客户端会保留原数据。','Use the original backup procedure. Uninstall keeps your data.');
  else text('policy','回滚前会先备份当前数据。操作期间将短暂停止采集。','Restoring saves a backup first. Monitoring pauses briefly.');
  text('backup','备份','Back up');text('restore','回滚','Roll back');text('folder','打开文件夹','Open folder');
  text('about','关于','About');text('version','版本 1.0.2','Version 1.0.2');text('update','检查更新','Check for updates');
  for(const id of ['stop','chainRow','backup','restore'])byId(id).hidden=s.external;
  for(const el of document.querySelectorAll('button,select')){
    el.disabled=s.busy||(!s.online&&['add','dashboard','open','chain'].includes(el.id))||(!s.host&&el.id==='stop');
  }
});
