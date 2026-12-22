# 全客户端模板验收记录

## 变更前

2026-12-22，Windows x64，Node 24.18.0。隔离发布仓库 main 原为 a2b33e1，无工作区修改。核对 origin/main 后快进至 c2ff0df，保留共享规则、智能标签、质量轮换与预览优先逻辑。现场已有后一次规则升级、两套采集、订阅服务、看板和网络监控。逐文件比对发现部署端另有报表、订阅管理、平台与桌面差异，发布不包含这些内容。沿用独立工作区和现有实验室。

原 Windows 账户下以两个外部内核路径运行以下隔离基线。188 项通过，失败和跳过均为 0。

```powershell
node --test --test-concurrency=3 mihomo-kuma/test/*export*.test.mjs mihomo-kuma/test/*publication*.test.mjs mihomo-kuma/test/multi*.test.mjs mihomo-kuma/test/path*.test.mjs mihomo-kuma/test/chain-client.test.mjs mihomo-kuma/test/subscriptions.test.mjs
```

## 验收清单

1. 按[完整需求](all-clients-template-goal.md)查验 14 个目标、旧字段、节点和完整配置的独立语义，优先 Shadowrocket。
2. 校验离线模板、业务顺序、在线来源与版本，固定后置、跟池优选和故障保护，页面桌面和移动布局。
3. 依次执行格式和发布回归、可信内核故障实验、Linux、OpenWrt 与 Android 实验。区分本轮与历史证据。
4. 复验含本机改动的合并副本，提交并核对远端，建立受限备份，最小范围部署和生产只读复验。

## 本轮结果与适用边界

[中文教程](multi-client-export.md) · [脱敏日志节选](template-evidence.txt) · [实验室复跑](chain-lab.md#复跑准备) · [升级和回滚](multi-client-export.md#升级和回滚)

Shadowrocket 扩展适配后的最终整套回归，发布仓库 758 项（264.0 秒），保留部署端差异的合并副本 776 项（275.7 秒）。两轮全部通过，无跳过、取消或待办。扩展适配期间的并行回归曾在 Clash Mi 内核首次业务连接得到 HTTP 502。当时测试端已收到探测请求，仍不能证明内核完成探测。现要求每条路径均有成功延时记录且选中预期路径后才发出单次业务请求，故障切换还要求实际观测到前置拒绝。该用例顺序独立复跑五次均通过，之后再串行运行两套全量回归。先前失败轮次不计作通过。

2026-12-22 首次上线前的全量回归在发布仓库通过 755 项（274.3 秒），保留部署端差异的隔离合并副本通过 773 项（270.4 秒）。两轮均为 0 失败、0 取消、0 跳过。另有 Windows 实验室 96 项、浏览器矩阵 27 项（包含父用例）及移动发布等 4 项独立运行，均通过。两套全量回归均启用 `NM_TEMPLATE_KERNELS=1`，单独运行的项目与全量有重合。

下表每种可用格式均有生成与检查证据。普通完整配置 13 个，链式完整配置 12 个，通用节点只提供普通订阅。每一行的验证仅限写明的层次。所有目标均未做物理真机验证。

| 客户端 | 普通格式 | 链式格式 | 内核 TCP 双跳 | 本轮应用、更新与限制 |
| --- | --- | --- | --- | --- |
| Shadowrocket | .conf 或 Base64 | .conf，chain | 待验 | 仅原生分节、组和规则回读。每个受保护目标的核对组首项 REJECT，设备是否识别链路和刷新仍待 iOS 实测 |
| Clash Verge Rev | YAML | dialer-proxy | Mihomo 1.19.31 | 内核逐跳、切换与失败，未操作正在使用的桌面应用 |
| FlClash | YAML | dialer-proxy | Concord 0.1.0+3 | 内核另测 Smart 及同分策略，未实测应用刷新 |
| Stash | YAML 子集 | dialer-proxy | 待验 | 仅格式、组与顺序。保留客户端本地设置，待验策略切换 |
| OpenClash | YAML | dialer-proxy | Mihomo 1.19.31 | QEMU OpenWrt 24.10.5，0.48.002 脚本订阅、更新、回滚，补测试端口后实拨。未测 LuCI、透明网关和防火墙 |
| Clash Mi | YAML | dialer-proxy | Mihomo 1.19.31 | WSL2 Ubuntu，1.0.34.2003 三版导入。应用要求 sudo，未授权应用启动，未计入应用双跳 |
| Clash Meta for Android | YAML | dialer-proxy | Mihomo 1.19.31 | API 33 上 2.11.38 APK，URL 导入、实拨、Fallback、全断、停服更新和回滚 |
| sing-box | JSON | detour | 1.12.14 | Windows 手选切换，Ubuntu 命令行加测试入站，三个版本实拨、全断，未测图形外壳刷新 |
| Surge | .conf | underlying-proxy | 待验 | 仅 Surge 5 语法子集和有序 FINAL，待验托管重载 |
| Loon | .lcf 或节点资源 | Proxy Chain | 待验 | 仅格式回读，验证前置在前、独立后置在后，待验设备导入与刷新 |
| v2rayN | Xray JSON 或 URI / Base64 | dialerProxy，固定单路径 | Xray 26.11.9 | Ubuntu 7.25.6 自带 Xray 26.10.10，分别手动导入三版实拨，未测客户端自动订阅 |
| v2rayNG | Xray JSON 或 URI / Base64 | dialerProxy，固定单路径 | Xray 26.11.9 | API 33 上 2.3.15 APK，CUSTOM 配置订阅、实拨、全断、停服更新和回滚 |
| Quantumult X | .conf 或服务器资源 | 无可确认的双跳语法 | 不适用 | 仅回读 static、server_local、filter_local 和 final，待验 iOS 导入与刷新 |
| 通用节点 | URI / Base64 | 格式不表达链路 | 不适用 | 回读节点资源，实际协议由接收端决定，分流在客户端设置 |

- 14 个普通和 12 个链式目标均在隔离浏览器中创建独立实例，检查 1280 和 390 像素布局、选项、预览、草稿和发布后恢复、文件扩展名、MIME、同址更新、条件请求、模拟公网、回滚和服务重启。通用项切换节点编码。实验确认只在合成环境中执行，另测取消、错误与过期确认。以上为网页和订阅服务测试，手机宽度不能证明手机应用兼容。
- 25 种完整配置分别检查六种模板的原生输出、广告规则、AI 与 Google 冲突、视频、未命中、手填域名和网段优先级。每种用途要求六份输出有差异。Xray 只导出一个实际代理出口，业务不能各选不同出口。八个目标的普通和链式六模板共 96 份配置另经真实内核语法检查。
- Windows 实测使用回环 HTTP 前置 f1 / f2、后置 b1 和独立测试终点。连接日志和代理端口关联两跳。故障时观察前置拒绝并检查有无绕过。四类内核均额外用同一 CIDR 实测先拒绝后代理，再反过来先代理后拒绝。浏览器的域名命中测试依据实际导出规则顺序解析，无公网业务访问。
- 虚拟环境验证链式测试文件的初版、换前置和回滚。初始版本另测前置全断。实测命中仅覆盖测试入口的 TCP，不能推断系统 VPN、TUN、UDP、IPv6、真实 DNS、协议组合与后台更新都已通过。CMFA 有 20 次后台外部目的请求被夹具阻止，Linux 每版 10 次，均未向外转发。自动任务、出口 IP 变更、候选轮换和失败留存用合成历史与监测证据重放。
- 已复用现有 Windows 内核、WSL2、QEMU 和专用 Android 模拟器。没有可供隔离运行的 Apple 设备或可执行上述应用的授权模拟环境，不接管用户日常客户端。请按[真机复验步骤](multi-client-export.md#排错和真机复验)检查首次配置、同址刷新、前置全断和回滚。Shadowrocket 每次更新先核实「代理通过」及断链保护，若忽略 chain 字段则禁止启用。

## 上游依据、许可与转换结论

调研以 2026-12-22 核对到的仓库提交、文档和[固定实验构建](../lab/assets.json)为准。项目仅按需读取公开模板和规则，不把第三方代码、规则包、客户端或镜像打入发布。版本号表示测试构建或协议参考，不能识别接收端版本。部分站点实时访问不稳定时，结合已有网页快照、源码和实际构建核对。许可和商标以对应项目为准。

### 妙妙屋与规则集

- [妙妙屋 c60e03b](https://github.com/iluobei/miaomiaowu/tree/c60e03b6f38d00cbadb3b1ebd3a3a4446fe6d1a6)与本轮查询的主分支一致。README 标注 MIT，根目录未见独立 LICENSE，前端目录有单独的 MIT 文本。这不能代表所有外部数据均为 MIT。
- V2 使用 ACL4SSR 风格 INI，按 ruleset 和 custom_proxy_group 顺序构建规则与组。实测 [ACL4SSR Mini NoAuto](https://github.com/ACL4SSR/ACL4SSR/blob/5ff7653a9d/Clash/config/ACL4SSR_Mini_NoAuto.ini) 为 4 组、12 条规则，仓库标注 CC BY-SA 4.0。只将规则库内部已知的相对路径映射到相应公开仓库。外部列表含 URL-REGEX 和 PROCESS-NAME 等无法等价迁移的内容，拒绝全量离线缓存。
- [V3 两份 YAML](https://github.com/iluobei/miaomiaowu/tree/c60e03b6f38d00cbadb3b1ebd3a3a4446fe6d1a6/rule_templates)本轮 HTTPS 获取、解析及重建均成功，每份 16 个策略组、25 条规则。Fake-IP 与 Redir-Host 区分 DNS 模式，均有真实策略组、业务规则、GEO 与外部规则集。按入选成员替换 `__PROXY_NODES__` 和 `__PROXY_PROVIDERS__`，链式重建拨号关系，不能保留未解析的 `dialer-proxy-group`。Redir-Host 的旧组名仅在能明确映射时修复并提示。
- 本轮外部依赖的 Custom_Proxy_Classical_IP 返回空载荷，两个 V3 的缓存请求均报 EXPORT_RULESET_EMPTY。ACL 方案报 EXPORT_RULESET_UNSUPPORTED。缓存缺失、GEO 依赖、不可转换的业务或直连策略都必须按实际预览处理。缓存成功的 domain、ipcidr、classical 子集在原 RULE-SET 位置展开，保留拒绝和顺序。离线内置模板独立可用，适合不希望依赖外部列表的设备。
- [后端订阅处理](https://github.com/iluobei/miaomiaowu/blob/c60e03b6f38d00cbadb3b1ebd3a3a4446fe6d1a6/internal/handler/subscription.go)的 clash-to-shadowrocket 保留 Clash YAML 并把部分 mrs 引用改为 yaml。shadowrocket 走转换分支，[前端 Producer](https://github.com/iluobei/miaomiaowu/blob/c60e03b6f38d00cbadb3b1ebd3a3a4446fe6d1a6/miaomiaowu/src/lib/substore/producers/shadowrocket.ts)可生成 proxies YAML。仅凭目标名无法判定收到原生完整配置。本项目独立生成 .conf 的 General、Proxy、Proxy Group、Rule 和 FINAL。妙妙屋还提供 QX 等专用模板路径，QX 可填充 server_local。

### Shadowrocket 扩展适配

核对 [NodeKit 的配置字段实验 3daf298](https://github.com/bgpeer/nodekit/blob/3daf298a0cc2c82702c62e35a2d4fe380704f1c4/claude/tools/srtest.py)、[订阅生成器 fb5fde2](https://github.com/Suehn/mihomo-subscription-builder/blob/fb5fde2613e01b9f50782303aef506c04df21a3f/src/subscription_builder/models.py) 和 [SubSkiff 845cd65](https://github.com/jojhaa/SubSkiff/blob/845cd65ab91aa7f52748f4a7dbbd2d9a18692fbb/src/generator/shadowrocket.rs)。NodeKit 版本标注 MIT，SubSkiff 使用 GNU AGPL。另一仓库未确认许可。仅参考字段语义，未执行这些脚本或复制其实现。根据配置行实验使用 obfs=websocket、obfs-uri 和 obfs-host。Reality Vision 采用 publicKey、shortId、xtls=2、peer 和来源指定的 client-fingerprint。VLESS 若带 VMess 兼容项 cipher，仅接受 auto、alterId 0、encryption none 同时成立。其他组合不推测。上述资料为社区依据，本轮没有 iOS 实机或真实握手验证。

新增合成用例检查原生完整配置与节点链接隔离、完整链路、保留 TLS 参数、拒绝冲突、固定成员和整组失效保护、风险变化及自动发布后的恢复。详见[参数限制和核对步骤](multi-client-export.md#shadowrocket-扩展协议核对)。

### 客户端参考

| 目标 | 实现依据及许可 |
| --- | --- |
| Shadowrocket | 商业客户端。[社区手册 57ef0b3](https://github.com/LOWERTOP/Shadowrocket/tree/57ef0b35d0)、[示例](https://lowertop.github.io/Shadowrocket/lazy_group.conf)及 [chain 例子](https://github.com/hellodword/nixos-config/blob/3f259a35c7ef1f98fb5fe6915c764795d84f1574/scripts/vps/clients.py)。未获得覆盖各版本的官方 chain 兼容性承诺 |
| Stash、Surge、Loon | 商业客户端。[Stash 拨号代理](https://stash.wiki/proxy-protocols/dialer-proxy)、[Surge 5 代理参数](https://manual.nssurge.com/policies/parameters.html#proxy-chain)、[Loon 节点文档](https://nsloon.app/docs/Node/)及[链式输出参考](https://github.com/mmwx-group/mmwX-plugins/blob/2224bc821018db06b3e150846cfd26b6e562de92/proxyparser/substore/loon_config.go)。各自使用独立语法 |
| Quantumult X | 商业客户端。[官方样例 093faf0](https://github.com/crossutility/Quantumult-X/blob/093faf010a/sample.conf)支持本地策略、服务器、过滤规则及 UDP 拒绝。未找到可安全表达后置经指定前置拨号的字段。未假定样例可再分发 |
| Clash Verge Rev、FlClash | [Verge b0a3d70](https://github.com/clash-verge-rev/clash-verge-rev/tree/b0a3d70ccc)、[FlClash d488ab6](https://github.com/chen08209/FlClash/tree/d488ab6178)、[Concord fcd534e](https://github.com/concord-net/concord/tree/fcd534e142) 均标注 GPL-3.0。[Mihomo 008b91b](https://github.com/MetaCubeX/mihomo/tree/008b91bfe8) MIT，依据[拨号代理文档](https://wiki.metacubex.one/config/proxies/dialer-proxy/) |
| OpenClash、Clash Mi、CMFA | [OpenClash e553e82](https://github.com/vernesong/OpenClash/tree/e553e82e01) MIT，[Clash Mi c817f2a](https://github.com/KaringX/clashmi/tree/c817f2adb1) 和 [CMFA a4d06ce](https://github.com/MetaCubeX/ClashMetaForAndroid/tree/a4d06cee6b) GPL-3.0。分别从配置脚本、安装链接及 Android URL 配置导入 |
| sing-box | [拨号](https://sing-box.sagernet.org/configuration/shared/dial/)与[规则动作](https://sing-box.sagernet.org/configuration/route/rule_action/)，[1.12.14](https://github.com/SagerNet/sing-box/releases/tag/v1.12.14) 随包 LICENSE 为 GPL-3.0-or-later 并附名称及关联声明限制 |
| v2rayN、v2rayNG | [7.25.6](https://github.com/2dust/v2rayN/tree/7.25.6) 与 [2.3.15](https://github.com/2dust/v2rayNG/tree/2.3.15) 标注 GPL-3.0。核对自定义 JSON 导入和 [Xray sockopt 26.11.9](https://github.com/XTLS/Xray-core/blob/v26.11.9/infra/conf/transport_sockopt.go) 的 dialerProxy。Xray-core 标注 MPL-2.0 |
| 通用节点 | 参照 [SIP002](https://github.com/shadowsocks/shadowsocks-org/blob/master/docs/doc/sip002.md) 和各客户端协议实现。URI 与 Base64 只编码成员，接收端独立管理路由 |

## 复跑及失败处理

用[实验室准备步骤](chain-lab.md#复跑准备)在独立源码目录安装锁定依赖和两个指定的 YAML 内核，准备临时端口及一次性凭据。运行账户要能使用 DPAPI 和用户目录 ACL。已下载的资产可以离线复核。以下各块都在隔离工作区执行，物理设备复验另行安排。

```powershell
npm run lab:prepare -- windows linux openwrt android --offline
$env:NM_SING_BOX = (Resolve-Path diagnostics/research/sing-box-1.12.14-windows-amd64/sing-box.exe).Path
$env:NM_XRAY = (Resolve-Path diagnostics/research/xray.exe).Path
$env:NM_TEMPLATE_KERNELS = '1'
node --test mihomo-kuma/test/template-matrix.test.mjs
node --test mihomo-kuma/test/template-browser.test.mjs
npm run lab:windows
npm test
```

```powershell
npm run lab:profiles
wsl.exe -d Ubuntu --exec bash lab/linux.sh
wsl.exe -d Ubuntu --exec sh lab/openwrt.sh
.\lab\android.ps1 start
try { npm run lab:android } finally { .\lab\android.ps1 stop }
```

Android 命令适用于已按[专用 AVD 步骤](chain-lab.md#android)初始化的环境。已有资产本轮复核 Windows 2、Linux 6、OpenWrt 62、Android 5 个 SHA-256。不要操作真实设备、生产控制接口或正在使用的配置。合并副本只引入需保留的源码差异，使用相同依赖、合成节点和临时存储再次执行全量测试。

首次自动化暴露了新版 Android 的通知权限弹窗、旧测试的确认和场景假设、部分旧请求缺少格式字段，以及一次 Fallback 内核健康检查尚未完成的 502。已修复弹窗处理、兼容入口和测试，内核实验在收到新实例对应路径的探测证据后才拨号。单独复跑和全量回归分别记录，重叠测试不累加。真实故障不通过时检查每跳日志，不允许取消断链检查或改为单跳。

## 发布验收

正式切换前比对远端提交、已测源码及合并差异。核对现有订阅的输出摘要、绑定、计划和令牌，创建仅原账户与系统可读的备份，逐项校验并以 SQLite 在线备份保留 WAL 中的数据。切换后只读复验网页、服务、采样推进、历史及链接连续性。生产目录、网络信息、备份清单、运行日志和切换记录仅留在部署主机。出现漂移须停止覆盖，按[升级和回滚](multi-client-export.md#升级和回滚)核实当前记录后只恢复本次代码，保留增长的历史。
