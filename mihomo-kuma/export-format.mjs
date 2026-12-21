import {yaml} from './subscription-model.mjs';
export function formatExport(config,settings,counts){
 if(settings.routingMode==='ordinary'){
  const header=['Network Monitor · 普通代理配置（UTF-8）',
   counts.regions+' 个地区，'+counts.nodes+' 个节点。节点选择组可直接选择全部入选节点。',
   '此文件含节点凭据，请妥善保管。'];
  return header.map(line=>'# '+line).join('\n')+'\n\n'+yaml.stringify(config,{lineWidth:0});
 }
 const free=settings.routingMode==='free',grouped=settings.routingMode==='per-back';
 const lines=['Network Monitor · 独立链式配置（UTF-8）',
  `前置 ${counts.fronts} 个 / 出口 ${counts.backs} 个 / 可选链式组合 ${counts.pairs} 个 / 实际节点定义 ${config.proxies.length} 个`,
  grouped?'每个出口有独立策略组。请在模板策略组或“节点选择”中选定后置，组内只切换该后置的完整路径。':
  free?'模式：自由搭配。在“前置选择”组选择前置，在“出口选择”组选择出口；若名称与模板冲突，会附加编号。':'模式：固定组合。在“链式出口”或业务策略组中选择“前置原名 → 出口原名”。',
  free?'切换前置会影响所有出口的新连接；已有连接可能沿用原路径。监测、核验和地区证据仅对应具体组合，不保证切换后的实时状态。':'每个出口通过指定前置拨号；前置定义不作为业务策略组的直接出口。',
  grouped?'路径名称由前置名和后置简称组成。出口 IP 取决于后置服务商。此文件含节点凭据，请妥善保管。':'节点保留原名；同名时增加来源和短编号。此文件含节点凭据，请妥善保管。',
  '仅生成独立文件，不覆盖或切换日常 Clash 配置，不改变监控轮换。'];
 return lines.map(line=>'# '+line).join('\n')+'\n\n'+yaml.stringify(config,{lineWidth:0});
}
