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
document.querySelectorAll('button').forEach(button=>button.onclick=()=>window.chrome.webview.postMessage(button.id));
window.chrome.webview.addEventListener('message',({data:s})=>{
  const zh=s.lang==='zh-CN', t=(a,b)=>zh?a:b, text=(id,a,b)=>{byId(id).textContent=t(a,b);};
  document.documentElement.lang=s.lang;
  document.documentElement.classList.toggle('dark',s.dark);
  const code=s.phase.replace(/^ERROR /,'');
  const stage=stages[code]?.[zh?0:1]??code;
  const error=s.phase.startsWith('ERROR');
  byId('state').classList.toggle('up',s.online);
  byId('state').textContent=s.busy?t('正在处理，请稍候…','Working…'):s.online?
    t('已连接','Connected')+'   ·   '+s.origin:(error?t('失败 · ','Failed · '):'')+stage;
  text('theme', '主题 · '+({auto:'系统',light:'浅色',dark:'深色'})[s.theme], 'Theme · '+s.theme);
  text('language','English','简体中文');
  text('title',s.first?(s.external?'已找到现有监控':'开始监控你的线路'):'控制中心',
    s.first?(s.external?'Existing installation found':'Set up your first monitor'):'Control center');
  if(s.external)text('guide','桌面、浏览器和 FlClash 增强版共用原有服务。历史记录和发布链接留在原目录，无需重新添加订阅。','Desktop, browser and FlClash use the existing services. History and published links stay in place. No need to re-enter subscriptions.');
  else text('guide','先添加普通 / 前置 HTTPS 订阅，启用并保存，再查看首轮结果。默认启用测速和出口 IP 核验，按流量计费时请先检查监控设置。','Add and enable an HTTPS front subscription, save it, then check the dashboard. Review speed tests and exit IP checks first on metered networks.');
  text('dashboard','打开看板','Dashboard');text('add','添加订阅','Add subscription');text('open','在浏览器打开 ↗','Open in browser ↗');
  for(const id of ['dashboard','add'])byId(id).classList.toggle('primary',id===(s.first&&!s.external?'add':'dashboard'));
  text('services','后台服务','Background services');
  text('diagnose','诊断','Diagnose');
  if(s.external)text('detail','由原启动器管理。连接异常时检查原计划任务、监听端口和运行账户，再重新连接。','Managed externally. Check the original task, port and Windows account before reconnecting.');
  else text('detail',error?'检查网络、剩余空间和文件权限，再尝试修复。修复会重新自检并启动后台。':'退出客户端后仍会采集。启用链式监控前，请先添加后置来源。',error?'Check connectivity, disk space and permissions. Repair repeats setup and restarts monitoring.':'Monitoring continues after exit. Add a back subscription before enabling chains.');
  text('repair',s.external?'重新连接':s.host?'重启并修复':'启动并检查',s.external?'Reconnect':s.host?'Restart & repair':'Start & check');
  text('stop','停止','Stop');text('chain',s.chain?'关闭链式':'开启链式',s.chain?'Disable chains':'Enable chains');
  text('login','登录自启 · '+(s.login?'开':'关'),'Start at sign-in · '+(s.login?'On':'Off'));
  text('data','数据与恢复','Data and recovery');
  if(s.external)text('policy','请按原部署的完整备份流程恢复。卸载客户端不会删除原有服务、密文或数据库。','Follow the original backup procedure. Uninstalling the desktop app leaves services, vaults and databases intact.');
  else text('policy','备份和回滚会短暂停止采集。回滚恢复最近一份快照，并先保存当前数据。卸载保留数据。','Backups briefly pause monitoring. Rollback saves current data before restoring the latest snapshot. Uninstall keeps your data.');
  text('backup','备份','Back up');text('restore','回滚','Roll back');text('folder','打开目录 ↗','Open folder ↗');
  if(s.first&&!s.external)text('tip','第 1 步 · 检查服务　　第 2 步 · 添加并启用来源　　第 3 步 · 查看首轮结果','1  Check services     /     2  Enable a subscription     /     3  Review the first samples');
  else text('tip','关闭窗口会收至托盘。右键托盘图标可退出客户端。','Closing hides the window. Right-click the tray icon to quit.');
  text('update','检查更新','Check for updates');
  for(const button of document.querySelectorAll('button')){
    button.hidden=s.external&&['stop','chain','backup','restore'].includes(button.id);
    button.disabled=s.busy||(!s.online&&['add','dashboard','open','chain'].includes(button.id))||(!s.host&&button.id==='stop');
  }
});
