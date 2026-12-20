// Only this fixed vocabulary may cross the backend boundary. Never persist
// provider bodies, command output, exception text, URLs or credentials.
export const GEO_ERRORS = {
  geo_unavailable:['response','本地地区库尚未就绪或未收录此 IP，暂时无法确定地区'],
  token_missing:['credentials','后端 Token 未配置或无法解密'],
  node_unavailable:['inventory','当前配置中已无此节点'],
  config_unverified:['configuration','编译配置与运行库存无法对应'],
  config_changed:['configuration','核验期间配置或节点身份发生变化'],
  provider_unverified:['subscription','订阅本地缓存缺失、过期或存在不支持的覆盖'],
  chain_unsupported:['chain','链式依赖循环、缺失或动态策略无法确定'],
  protocol_unsupported:['configuration','协议或附加功能尚未完成独立通道验证'],
  dns_unsupported:['dns','DNS 策略无法在独立实例中安全复现'],
  tun_interference:['isolation','主 TUN 已开启，无法保证独立出站路径'],
  core_binary:['instance','监控专用内核缺失或校验失败'],
  core_version:['instance','内核版本尚未验证'],
  instance_start:['instance','独立实例启动或配置校验失败'],
  instance_timeout:['instance','独立实例启动超时'],
  route_unverified:['route','实际连接链无法证明目标节点为最终出口'],
  proxy_connect:['connect','目标代理连接建立失败'],
  tls_failed:['tls','查询连接 TLS 握手或证书校验失败'],
  request_timeout:['request','查询连接超时'],
  http_unauthorized:['response','查询服务拒绝凭据（HTTP 401/403）'],
  http_rate_limited:['response','查询服务限流（HTTP 429）'],
  http_error:['response','查询服务返回非成功状态'],
  response_too_large:['response','查询响应超过允许大小'],
  invalid_response:['response','查询响应格式或 IP / 地区无效'],
  query_failed:['request','查询未完成'],
  interrupted:['recovery','上次核验中断，保留历史并延后自动重试'],
  disabled:['control','核验已关闭'],
};
export const geoError=code=>Object.assign(new Error(code),{geoCode:code});
const DETAILS=new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE','ENETUNREACH','EHOSTUNREACH','ENOTFOUND','EAI_AGAIN',
  'CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ERR_TLS_CERT_ALTNAME_INVALID','ERR_SSL_WRONG_VERSION_NUMBER','ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE']);
export const safeDetail=error=>DETAILS.has(error?.detail??error?.code)?(error.detail??error.code):null;
export function coreDiagnostic(line){
  const patterns=[['core_reality_auth',/reality.*(auth|verif|fail)|authentication failed/i],['core_certificate',/x509|certificate/i],
    ['core_dns',/resolve.*(fail|error)|no such host|dns.*(fail|timeout)/i],['core_timeout',/timeout|deadline exceeded/i],
    ['core_refused',/refused/i],['core_reset',/reset by peer|forcibly closed/i],['core_eof',/\bEOF\b/i],['core_handshake',/handshake.*(fail|error)/i]];
  return patterns.find(([,regex])=>regex.test(line))?.[0]??null;
}
const CORE_DETAILS=new Set(['core_reality_auth','core_certificate','core_dns','core_timeout','core_refused','core_reset','core_eof','core_handshake']);
export const safeCoreDetails=details=>Array.isArray(details)?[...new Set(details.filter(s=>CORE_DETAILS.has(s)))]:[];
export function safeFailure(error,operation=null) {
  const code=Object.hasOwn(GEO_ERRORS,error?.geoCode??error?.message)?(error.geoCode??error.message):'query_failed';
  return {code,stage:GEO_ERRORS[code][0],message:GEO_ERRORS[code][1],operation:['prepare','exit_ip','region'].includes(operation)?operation:null,
    ...(safeDetail(error)?{detail:safeDetail(error)}:{}),...(safeCoreDetails(error?.transport).length?{transport:safeCoreDetails(error.transport)}:{})};
}
export const invalidatesPath=code=>['node_unavailable','config_unverified','config_changed','provider_unverified','chain_unsupported',
  'protocol_unsupported','dns_unsupported','tun_interference','core_version','route_unverified','interrupted'].includes(code);
