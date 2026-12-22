# 协议适配与链式验收

2026-12-22 · [使用教程](multi-client-export.md) · [模板与历史构建](template-acceptance.md) · [实验室](chain-lab.md) · [资料索引](#资料索引)

**交付范围**　14 个普通目标，其中 13 个有完整配置，12 个有完整链式配置。普通和链式按各自入口判断。新增转换均要求实验性确认。所有物理设备待验。CMFA 模拟器的 Mieru 刷新有失败记录，不能用于确认日常可用性。

## Shadowrocket 同输入对照

两版使用合成排名、固定后置 b1、十个前置、每组名额 10，第三及第八位改成不同的 TCP Mieru。其余为 HTTP。先在基线运行相同夹具，再用 [protocol-export.test.mjs](../mihomo-kuma/test/protocol-export.test.mjs) 从 YAML 解析至预览、确认、生成、回读、重启与自动更新。下表每个编号都对应到 b1 的完整组合。

| 版本 | 原入选 | 实际保留的前置顺序 | 后置 | 结果 |
| --- | ---: | --- | --- | --- |
| main 1b4a10a | 10 | 1、2、4、5、6、7、9、10 | b1 | 8 条，原协议表跳过两条 |
| 当前 | 10 | 1、2、3、4、5、6、7、8、9、10 | b1 | 10 条，逐一核对十条 chain，未补位 |

下列为合成片段，名称缩短，地址只在隔离实验中替换为实际监听端口。勿导入日常配置。

```ini
[General]
close-if-proxy-chain-missing = true
udp-policy-not-supported-behaviour = REJECT
[Proxy]
F3 = mieru, 127.0.0.1, 2002, u2, password=p2, transport=TCP, udp=false
F8 = mieru, 127.0.0.1, 2007, u7, password=p7, transport=TCP, udp=false
B1-3 = http, 127.0.0.1, 19000, fixture, fixture-private, chain=F3
B1-8 = http, 127.0.0.1, 19000, fixture, fixture-private, chain=F8
[Proxy Group]
节点选择 = select, B1-3, B1-8
核对两跳 · 节点选择 = select, REJECT, 节点选择
[Rule]
FINAL,核对两跳 · 节点选择
```

| 入口 | 证据与交付 | 限制与复核 |
| --- | --- | --- |
| 手动添加 | Mieru 项目列出客户端，社区手册列出协议。App Store 美区查询到 2.2.93，2026-10-29 | 手册混有测试版。正式版最低门槛未知。先看编辑器有无 Mieru，逐项填入并回导对照 |
| 分享 | 官方简单 URL 与社区订阅插件有交集。样例 `mierus://u2:p2@127.0.0.1?profile=F3&port=2002&protocol=TCP#F3` | 核对名称、独立 query 端口、认证与 TCP。未验证点击唤起，未支持完整 protobuf 分享 |
| 首页 Subscribe | 将上述逐行 UTF-8 资源整体 Base64。插件写 profile 和 fragment。另有混合订阅失败报告，缺原始样例 | 只接受来源省略 udp。显式关闭与开启均无可靠 URL 表示。先用单行，再混合 HTTP 以外的已支持节点，核对数量，刷新后复核。无链路 |
| 普通原生 .conf | Shepherd Golden Test 明示位置用户名。密码、transport 和 udp 用键值。省略 udp 时保守关闭，显式 true 才开启 | 拒绝原生 IPv6 歧义、范围端口、非 TCP、保留字符、空认证、复用和额外握手设置。设备导入待验 |
| 链式 .conf | 后置写 `chain=前置`。客户端先到前置，再经其拨后置。TCP 表示与前置的传输，业务 UDP 始终关闭 | 仅作前置。后置 Mieru 的拨号和失败语义待验。设备必须检查「代理通过」、缺引用拒绝及核对组实际选择 |

独立读取两条 Mieru 行，分别还原认证和引用到临时 Mihomo，在两台合成接收器上逐一观察 f1/b1、f2/b1。每次分别断前、断后，失败且未出现无前置直拨。此实验检验字段和方向，iOS 的解析、首次默认拒绝、UDP、断链和更新仍待验。修改用户名为 `username=`、删密码、改传输或开启链式 UDP 均使回读失败。WireGuard 作不兼容反例，固定成员或整组失效阻断。

## 十四个目标

表中列的是项目可生成的**严格子集**。每行普通完整栏也是可作前置的集合，除 QX 和通用外，链式后置为同集合扣除最后一栏明确排除的项。“无”表示未提供该入口。HY1、HY2 分别指 Hysteria 和 Hysteria2，TUIC 指 v5，HTTP 包括可表达的 HTTPS。节点四项指 SS、VMess、VLESS、Trojan。完整六项在节点四项上增加 HTTP、SOCKS5。源 15 项为完整六项加 SSR、Snell、HY1、HY2、TUIC、WireGuard、Mieru、AnyTLS、SSH。

| 目标与参考平台 | 仅节点格式及协议 | 普通完整配置及协议 | 链式字段、后置排除和本次变化 |
| --- | --- | --- | --- |
| Shadowrocket / iOS | Base64 节点四项，新增 Mieru、AnyTLS、HY2、TUIC、认证 SOCKS5 | .conf 完整六项，新增 Mieru、HY2、TUIC | chain，新增三项仅前置。首页与配置入口独立 |
| Clash Verge Rev / 桌面 | 无 | YAML 源 15 项 | dialer-proxy，透传。补 Mieru 及角色验证、路径计数 |
| FlClash / 桌面 | 无 | Concord YAML 源 15 项 | dialer-proxy，透传。独立跑 Concord 的角色及 Mieru 验证 |
| Stash / iOS、tvOS、Mac | 无 | YAML 源 15 项。原 SS、VMess、Trojan、HTTP、SOCKS5 外新增十项 | dialer-proxy，排除 HY1、HY2、TUIC、WireGuard 后置。转换用户名、认证、速率、版本、transport，支持 gRPC 和 Vision 子集 |
| Surge / iOS、Mac | 无 | .conf 完整六项、AnyTLS、Snell、HY2、TUIC、SSH。含新增 VMess、VLESS | underlying-proxy，排除 HY2、TUIC 后置。新增 WS、VLESS TLS gRPC、Reality 和 SSH 主机公钥 |
| Loon / iOS | loon 文本，与普通完整同集，另补 HTTP 与 SOCKS5 | .lcf 完整六项、SSR、Snell、Mieru、AnyTLS、HY2。含新增 VMess、VLESS | [Proxy Chain] 前置在先。排除 HY2 后置。补 WS、chrome、Reality。gRPC 明确仅普通 |
| Quantumult X / iOS | qx 文本，与完整同集 | .conf 完整六项、Mieru、AnyTLS、HY2。两入口新增 VMess、VLESS 及后三项 | 无。server_remote 仅资源，未确认可闭合、可拒绝断链的双跳字段 |
| sing-box / Windows、Linux | 无 | JSON 完整六项，新增 AnyTLS、HY1、HY2、TUIC、SSH | detour，排除 HY1、HY2、TUIC 后置。新增 gRPC、Vision、业务网络限制 |
| v2rayN / Windows、Linux | URI 或 Base64 节点四项，新增 HY2 | Xray JSON 完整六项 | sockopt.dialerProxy，单路径。新增 gRPC、Vision。HY2 仅节点 |
| v2rayNG / Android | URI 或 Base64 节点四项，新增 HY2 | Xray JSON 完整六项 | sockopt.dialerProxy，单路径。新增 gRPC、Vision。单独验证 Android 对应输出 |
| OpenClash / OpenWrt | 无 | YAML 源 15 项 | dialer-proxy，透传。补 Mieru、角色与订阅脚本回归 |
| Clash Mi / Linux | 无 | YAML 源 15 项 | dialer-proxy，透传。补 Mieru、角色与桌面导入回归 |
| Clash Meta for Android / Android | 无 | YAML 源 15 项 | dialer-proxy，透传。新增 Mieru 模拟器复验与更新故障警告 |
| 通用节点 / 接收端自定 | 逐行 URI 或 Base64 节点四项、HTTP、SOCKS5、HY2，新增 Mieru、AnyTLS、TUIC | 无 | 无。逐行 URI 与外层编码均不承载通用链路、规则或失败语义 |

表内透传按原有内核验证机制保留来源。角色探针成功只证明对应内核能加载示例。某些协议后置需 UDP 拨号，实际能否经过指定前置取决于组合。没有逐对实拨的配置不能据此推定可用。

## 解析、选线与保护

1. [来源解析器](../mihomo-kuma/subscription-model.mjs)读取 Clash YAML proxies、payload 与受限 provider。解析阶段按上述 15 项、有效主机、数值端口和唯一名称检查，应用来源覆盖及名称过滤。已有 dialer-proxy 不作直接节点。仅 ports 或 port-range 而缺单端口的来源会先被拒。输出 URL 能力不会反向增加 URI 输入、扫描或监控池。密码等字符串应在 YAML 中加引号，避免数字或布尔类型误读。
2. 监控使用已选内核。固定 Mihomo 1.19.31 与 Concord 0.1.0+3 对源 15 项各取一个最小样例，分别作普通、HTTP 后置的前置、HTTP 前置的后置，均通过配置加载。适用字段见 [protocol-check.mjs](../lab/protocol-check.mjs)。最初将 Stash 的 user、up-speed 当来源时不能保真，按内核字段改回 username、up/down 后再做目标转换。原始 YAML 的连接能力以实际握手为准。
3. [目标注册表](../mihomo-kuma/export-clients.mjs)区分默认节点、普通原生变体与链式。旧实例按原有 format 与 clientVersion 复核，省略格式按历史默认恢复。新建实例才能安全切换已发布的格式。保留版本标签及旧链接、令牌、模板与回滚流程。标签不代表 App 版本探测。
4. 原评分、名额、窗口、排除和固定出口选完后再[检查转换](../mihomo-kuma/export-compatibility.mjs)。普通动态成员允许跳过。链式按后置跟随时只跳过未实现的前置协议和沿用原 Shadowrocket 策略的 VLESS 指纹。缺认证、冲突、固定成员、不可转后置、某后置零剩余都阻断。一个组合可有两个端点问题，明细条数可能大于路径损失。代号按同次来源顺序生成，明细不回显原名、未知键、地址和凭据。
5. [发布复核](../mihomo-kuma/export-manager.mjs)绑定选择前后的成员顺序、版本、配置、模板、规则与出口证据。先检查引用闭合，再分格式编码、回读、校验已发布记录。INI 检查节、认证和边，JSON 检查出站与动作，YAML 反解析比对，节点资源解码再查字段。格式检查不能代替客户端解析。扩展协议按角色提示确认，扩展配置还将全体节点连接定义摘要保存在密文内，自动任务发现变化即保留上版。因此即便只轮换同组的其他节点也可能需重审。失败保留上版只影响服务器，无法停用设备缓存。显式业务分流沿用现有模板语义。

### 字段和版本边界

以下是目标转换的安全范围。原始透传目标保留来源及自身内核限制。其它格式遇到未列出的附加参数默认拒绝，避免静默删除。

| 参数 | 表达与拒绝条件 |
| --- | --- |
| Mieru | 仅明确 TCP、单端口、用户名与密码。Loon 用位置双引号，认证各 1–64 UTF-8 字节，udp 开启时显式 block-quic=false。QX 写 username、password、udp-relay，开启时加 udp-over-tcp。Stash 写 tcp，可保留枚举握手和复用模式。普通 URI 有独立 profile、port、protocol，IPv6 加方括号 |
| SS、SSR、Snell | SS 支持 aes-128-gcm、aes-256-gcm、chacha20-ietf-poly1305，拒绝 plugin。SSR 限 Loon、Stash 的密码、加密、协议和混淆子集，含参数。Snell 要求显式版本与 PSK，Loon、Stash 4/5，Surge 1–5，附加混淆未转换 |
| HTTP(S)、SOCKS5、Trojan | 可选认证必须成对。HTTP TLS 保留支持的 SNI，通用链接拒绝自定义 TLS 参数。首页 SOCKS5 要求可无歧义编码的认证。Trojan 密码及 TLS 必需。Loon 普通可用 Trojan WS 或 gRPC |
| VMess、VLESS | UUID、明确 AEAD 约束。Xray、Surge、QX 的 VMess 拒绝非零 alterId，Surge、QX 要求明确可表示的 cipher。VLESS 常规 encryption 仅 none，兼容 cipher 仅 auto 且需 alterId 0 与 none 同时成立。WS 新旧路径或 Host 不能冲突。gRPC 只保留可无歧义表示的单一服务名，Loon 不作链、Surge 限 VLESS TLS。未扩展 multi、HTTPUpgrade、XHTTP、mKCP、任意头或多路复用 |
| TLS、SNI、ALPN | 严格验证，冲突的 sni 与 servername 拒绝。QX 显式 tls-verification=true。ALPN 数组只收 h2、http/1.1、h3，原生 INI 仅 Shadowrocket 或 Surge 的 HY2、TUIC 单值。证书哈希和 ClientHello 指纹不可互换 |
| Reality、Vision | 仅 VLESS TCP、TLS、显式 SNI、xtls-rprx-vision、43 字符公钥和 1–8 字节十六进制短 ID。Xray、sing-box 还需显式支持的指纹，Shadowrocket 仅 chrome、firefox、safari、ios、android、edge。Loon 映射 chrome 到 tls-profile，Surge 的固定版本指纹不猜映射。未做 Reality 对端握手 |
| AnyTLS、HY1、HY2、TUIC | 密码或认证不可缺。HY1 仅 udp、auth-str、明确正整数 Mbps。Stash 转速率字段和 HY2 auth。Shadowrocket 原生 HY2 写 auth 和 peer，节点按链接方言。TUIC v5 需 UUID 与密码。拒绝未实现的端口跳跃、混淆、拥塞与早期数据设置 |
| SSH、WireGuard | SSH 只用账号密码与固定 Ed25519 主机公钥，Surge 单把 server-fingerprint，拒绝缺公钥与私钥引用。Stash WireGuard 单对端，IPv4、可选 IPv6、32 字节密钥、可选预共享密钥及 MTU。多对端、保留字节、额外路由或 DNS 不展开 |
| UDP 与默认值 | sing-box 的 SS、VMess、VLESS、Trojan、HY1/2、TUIC 来源未设时省略 network，关闭写 tcp，开启写两种网络。链式路由独立拒绝业务 UDP。Xray 也拒绝 UDP。Surge VMess 与 VLESS 自动支持 UDP，显式关闭无可靠等价项时阻断。不要将 QUIC 节点自身到服务器的传输与业务转发开关混用 |

### 只读影响统计

本机 24 小时窗口的脱敏快照有 358 个前置，其中 Mieru 36、VLESS 281、AnyTLS 10、VMess 27、HY2 4。36 个 Mieru 都带 udp 键，因此首页简单链接不能替代 .conf。只使用内存中的默认测试选线和只读证据，未修改真实设置。各次快照的排名可变。旧列只计协议表缺口，新列含字段和角色检查，不能用两列相减计算实际新增可用数。

| 多路径目标 | 旧协议表缺口，路径 / 涉及后置 | 新预览保留 / 25 | 新受影响后置 | 新原因和发布状态 |
| --- | --- | --- | ---: | --- |
| Shadowrocket | 8 / 4 | 24 | 1 | 跳过 1 条 VLESS 指纹，需确认 |
| Loon | 25 / 5 | 17 | 5 | 8 条 VLESS 指纹，阻断 |
| Stash | 23 / 5 | 11 | 5 | 14 条 VLESS 指纹，阻断 |
| Surge | 25 / 5 | 0 | 5 | Mieru 8、VLESS 指纹 14、VMess 加密 3，阻断 |
| sing-box | 8 / 4 | 16 | 5 | Mieru 8、VLESS 指纹 1，阻断 |
| 五个透传目标各自 | 0 / 0 | 25 | 0 | 无此项筛选损失，仍需目标验证 |

单路径 Xray 必须先指定后置，未代用户选择。QX 和通用没有链式入口。未测试发布任何真实数据。

## 应用实测与剩余缺口

下列“格式”包括代码生成与独立字段断言、服务端回读和测试下载。新增协议都跑过普通与适用角色的合成正反例。未列出的握手、同一协议交换前后角色、客户端系统级导入和真实网络均待验。内核测试将端口、入口及测试证书信任限制在临时进程，不改系统信任库。

| 目标 | 实际达到的层级 | 仍需验证或处理 |
| --- | --- | --- |
| Shadowrocket | 两入口格式、链与拒绝组、两行回读后独立实拨，浏览器预览和下载 | iOS 正式版与测试版分别导入，观察 UDP、代理通过、引用缺失、重载和缓存。AnyTLS 原生密码及版本、SSR、Snell、SSH、WireGuard、HY1 等缺逐项保真映射，不能从首页推断 .conf |
| Clash Verge Rev | Mihomo 1.19.31 加载源 15 项，HTTP 和 Mieru 前置实拨 | 未操作用户桌面。另核对导入合并、覆写和更新后实际内核 |
| FlClash | Concord 0.1.0+3 独立加载源 15 项，HTTP 和 Mieru 前置实拨 | 待验 App 配置同步、Smart 和实际嵌入版本 |
| Stash | 格式，iOS/tvOS 3.6+、Mac 4.3+ 参考 Mieru。dialer-proxy 参考 3.2.5 / 4.1 起 | 验证 SSH、速率、WireGuard、TUIC、握手模式和链式 UDP。未把 server-cert-fingerprint 当客户端指纹 |
| Surge | 格式。AnyTLS v2 参考 iOS 5.17 / Mac 6.4.3 起，VLESS 6 / 6.12 起。指纹名单 6.1 / 6.13 有版本绑定 | 手册示例支持 WireGuard 独立配置，尚无本项目对 peer、路由和依赖的完整转换。Mieru、SSR、HY1 原生证据不足。另验 SSH 主机公钥和托管更新 |
| Loon | 官方滚动节点文档与两入口格式。App 构建号未知 | 复验 [Proxy Chain] 与单节点参数。文档明确 gRPC 不能进链。TUIC、HY1、SSH、WireGuard 等未获完整等价字段及验证 |
| Quantumult X | 官方滚动样例与两入口格式。App 构建号未知 | 复验 TLS 验证、Mieru 的 UDP、server_remote 和静态策略。SSR 混淆资源等未完成等价转换，TUIC、SSH、WireGuard、Snell、HY1 证据不足。禁止把顺序策略当代理链 |
| sing-box | 1.12.14 Windows check、HTTP 和下列 14 组实拨。Linux CLI HTTP 三版 | 未测移动外壳。固定版无对应 Mieru 原生出站，WireGuard 需端点、路由与拨号规划。SSR、Snell 无本版可靠输出。Reality 仅校验 |
| v2rayN | 7.25.6 Ubuntu 虚拟桌面，内置 Xray 26.10.10 自定义 HTTP 双跳三版重导。另有 Windows Xray 26.11.9 九组实拨 | 订阅自动切换、自定义配置和 HY2 分享入口需分别验。应用可选其它内核不代表当前 JSON 能装载 |
| v2rayNG | 2.3.15 Android 13 模拟器真实 APK，CUSTOM HTTP 双跳、全断、订阅更新和回滚。另有 Windows Xray 26.11.9 九组实拨 | 待验手机系统 VPN、HY2 分享与新传输。两款 v2ray 客户端均未用 Xray JSON 模拟其它内核的 Mieru、AnyTLS、TUIC 或复合隧道 |
| OpenClash | 独立 Mihomo 的 HTTP、Mieru 前置。OpenWrt 24.10.5 虚拟机，0.48.002 脚本拉取 HTTP 双跳，NM_ROUTER_PASS、退出 0 | 无外部网卡，未验 LuCI、透明网关、防火墙、路由器内的 Mieru |
| Clash Mi | 独立 Mihomo 的 HTTP、Mieru 前置。Linux 1.0.34.2003 三版远程配置导入 | 应用内启动需要 sudo，未授权提权。仅导入，无应用内实拨结论 |
| CMFA | 独立 Mihomo 的 HTTP、Mieru 前置。2.11.38 Android 13 模拟器 HTTP 三版与 Fallback 通过。Mieru 见下 | **Mieru 更新失败**，保留专项提示。未证实其它版本或物理机表现 |
| 通用节点 | 普通 URI、Base64 反解，含非 ASCII、IPv6 与保留字符夹具 | 每个接收端单独核对协议、查询参数和 TLS 默认值。无统一完整配置或链式约定，未转换 SSR、SSH、Snell、HY1、WireGuard 的专有链接 |

### 实验记录

- [Mieru 实拨](../mihomo-kuma/test/protocol-wire.test.mjs) 六项。五种透传目标分别实际生成，FlClash 用 Concord，其余四项用指定 Mihomo。Shadowrocket 读取两条链后另建内核配置。各自观察前置到 HTTP 后置的测试出口。独立监听端口校验来源，后置或前置故障均无法访问目标，意外路径为零。
- [独立传输实验](../lab/sing-transport.test.mjs) 32 项。sing-box 分别跑 AnyTLS、HY1、HY2、TUIC、SSH，以及下述九组。v2rayN 和 v2rayNG 分别生成 Xray 配置，各跑 Trojan、VMess、VLESS、SS、SOCKS5、VLESS gRPC、VMess gRPC、Trojan gRPC、VLESS WS。每次只替换测试入站和本地证书信任，出口必须为 f1/b1。前后置分别故障，目标无旁路。SSH 用临时 Ed25519 固定公钥，错误公钥时未进入密码认证和通道。这里的故障注入点位于受控转发端，未模拟公网路由故障。
- HTTP 测试中 Linux 的 sing-box 和 v2rayN 依次观测 f1/b1 → f2/b1 → f1/b1，每版阻止 10 次额外请求。Clash Mi 记录导入。Android 的 CMFA 初始 f1/b1、停第一条后 f2/b1、全断拒绝、更新 f2/b1、回滚 f1/b1，v2rayNG 单路径全断后更新与回滚相同。两者 unexpected 均为 0，后台额外目的请求由夹具拒绝。没有向外部节点发流量。
- **CMFA Mieru 单独复现**。初次 f1/b1，断第一条转 f2/b1，全断拒绝。停服务、同址更新、启动后已下载新版，期望 f2/b1，业务却返回 EOF 或被阻断。延时、冷启动、重建转发、跳过故障的对照都出现失败。有成功健康检查也不能作为业务成功证据。仅重启隔离接收器且保留端口与认证的对照跑通首版、切换、全断、更新、回滚，unexpected 为 0。尚未区分接收器状态、模拟器转发和客户端重连影响。该对照不改变原故障结论，未给设备添加自动重启或绕行。
- 全部 14 个普通入口、12 个链式入口分别在独立浏览器实例检查 1280 和 390 像素布局、草稿恢复、预览确认、测试生成、下载、更新、条件请求、回滚与重启。增加 Shadowrocket 混合跳过明细和下载用例。模板矩阵对 25 种完整配置各测六方案。破坏链路引用、误指原始前置、未审阅变更与回滚记录通过负测。服务端拒绝坏配置的测试不能证明应用也会拒绝手工破坏的文件。
- 其他协议的逐角色加载见探针。没有可控对端的 SSR、Snell、WireGuard、Reality 和完整 UDP 数据流没有握手结论。Mihomo 解析器还列有 shadowquic、gost-relay、sudoku、masque、trusttunnel、openvpn、tailscale、zerotier、easytier 等。Surge 也列出 MASQUE、Trust Tunnel、Tailscale 等。现有来源校验、身份、隔离拨号和接入流程未覆盖这些协议，部分还依赖隧道、外部状态或设备权限。本次没有加入监控或伪造转换。

### 最短设备复验

1. 在单独测试配置记录系统、应用完整版本、正式或测试渠道、内核和入口。用 [15 项夹具](../lab/protocol-check.mjs) 的对应节点连接自有测试接收器，给每条路径独立认证和端口，替换不可连接的示例密钥、地址和证书。模拟器用项目专用端口，物理设备使用隔离测试网，不能照搬电脑的回环地址。
2. 按[教程](multi-client-export.md)从表中入口分别导入一个节点、普通完整配置、适用的链式配置。核对名称数量、认证、协议、端口、TLS/SNI、指纹、WS 路径和 Host、gRPC 服务名、UDP、版本、组与 FINAL。先测正确认证和证书，再用错误认证、错误公钥或不可信证书做反例。任何意外成功、丢字段或改协议都应停用。
3. 链式先拒绝业务。Shadowrocket 核对每个初始 REJECT 后才切到对应完整组。前后置分别记新连接和端口，必须同时看到预期顺序与出口。关首个前置，手选应失败，Fallback 只能换同后置。再断全部前置、单独断后置、在离线副本删除一条引用。任何后置裸拨、成功直连、跨组补位、未核对即出站均判失败。
4. 原地址切换到第二版再回滚并重拉，验证新连接实际换路及恢复。检查旧选择缓存、失败更新、重启、VPN、DNS、IPv6、UDP 与系统豁免。若只刷新规则、仅探测成功或刷新后丢引用，均不能启用周期更新。仅节点入口只验列表和独立连接，分流仍由应用负责。

## 资料索引

查阅日 2026-12-22。滚动文档和 HEAD 链接会更新，下列短哈希标明当日提交或文件 blob。社区实现的存在能证明有这种输出，不能证明某个商店版本已接受。仅参考公开语义，未引入第三方生成器代码。

- [Mieru 官方客户端清单](https://github.com/enfein/mieru#third-party-client-software)列出 Shadowrocket、Clash Verge Rev、Clash Mi 等。[URL 代码](https://github.com/enfein/mieru/blob/HEAD/pkg/appctl/url.go) 文件 afd9f3a0 说明简单链接的 profile、port、protocol。另参照 [Mihomo Mieru](https://wiki.metacubex.one/config/proxies/mieru/)。
- [Shadowrocket 网站](https://shadowlaunch.com/)、[商店](https://apps.apple.com/us/app/shadowrocket/id932747118)和[美区版本查询](https://itunes.apple.com/lookup?id=932747118&country=us)用于渠道核查。[非官方手册 57ef0b3](https://github.com/LOWERTOP/Shadowrocket/blob/57ef0b35d008f3560dc288f7766b7c2c3e7a5d2f/README.md)说明协议清单、代理通过、缺失关闭、更新保留及 HY2、TUIC 字段，未给 Mieru 原生行。
- [Shepherd 64837e2 测试](https://github.com/hg-claw/Shepherd/blob/64837e28bfe699f35d27d607fff5987a5df36952/internal/plugins/subgen/render_shadowrocket_test.go)的 TestShadowrocket_MieruLine 和[同版本实现](https://github.com/hg-claw/Shepherd/blob/64837e28bfe699f35d27d607fff5987a5df36952/internal/plugins/subgen/render_surge.go)同源，只有 Shadowrocket 分支，不能推给 Surge。[独立 chain 示例 3f259a3](https://github.com/hellodword/nixos-config/blob/3f259a35c7ef1f98fb5fe6915c764795d84f1574/scripts/vps/clients.py)支持引用方向。[submorph](https://github.com/Juwan-Hwang/submorph/blob/033cae9/src/output/shadowrocket.rs)和 [tower](https://github.com/pengchujin/tower/blob/d1779ae/TowerTests/MieruTests.swift)各自缺相同输出，不足以排除客户端能力。
- [Xboard #1052](https://github.com/cedar2025/Xboard/issues/1052)引出[订阅插件 1.0.3](https://github.com/xiaoyaohanyue/xb-shadowrocket-mieru/blob/HEAD/Plugin.php)文件 e44eac14，两者同一线索。作者自述由 AI 编写，未提供本项目所需设备证据。[#1093](https://github.com/cedar2025/Xboard/issues/1093)报告拉取失败，无法归因。[Xboard 输出](https://github.com/cedar2025/Xboard/blob/HEAD/app/Protocols/Shadowrocket.php)文件 9d918b83 及 [Sub-Store URI](https://github.com/sub-store-org/Sub-Store/blob/db2bea4c84e7b14a73b8af9ab91f8500e4ac2d0b/backend/src/core/proxy-utils/producers/uri.js)和[用例](https://github.com/sub-store-org/Sub-Store/blob/db2bea4c84e7b14a73b8af9ab91f8500e4ac2d0b/backend/src/test/proxy-producers/text.spec.js)用于链接方言、认证和 TLS 参数。
- [Stash 字段](https://stash.wiki/proxy-protocols/proxy-types)与[拨号代理](https://stash.wiki/proxy-protocols/dialer-proxy)、[Loon 节点](https://nsloon.app/docs/Node/)、[QX 样例](https://github.com/crossutility/Quantumult-X/blob/master/sample.conf)文件 70a0f850 和 [QX #100](https://github.com/crossutility/Quantumult-X/issues/100)。分别依据 YAML、位置参数、QX 本地和远程资源的说明。QX TLS 不依赖省略值。
- Surge 官方[上游策略](https://manual.nssurge.com/policies/parameters.html#underlying-proxy)、[TLS](https://manual.nssurge.com/policies/tls.html)、[VMess](https://manual.nssurge.com/policies/vmess.html)、[VLESS](https://manual.nssurge.com/policies/vless.html)、[AnyTLS](https://manual.nssurge.com/policies/anytls.html)、[SSH](https://manual.nssurge.com/policies/ssh.html)、[TUIC](https://manual.nssurge.com/policies/tuic.html)、[HY2](https://manual.nssurge.com/policies/hysteria2.html)、[Snell](https://manual.nssurge.com/policies/snell.html)分别限定参数。VMess 在部分版本需文本编辑，不能仅看编辑器。上游代理与 QUIC 跳端口冲突。
- [Mihomo v1.19.31 解析器](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/adapter/parser.go)与[出站源码](https://github.com/MetaCubeX/mihomo/tree/v1.19.31/adapter/outbound)用于核对源字段。[sing-box v1.12.14](https://github.com/SagerNet/sing-box/tree/v1.12.14/option)的 tls、vmess、vless、trojan、shadowsocks、anytls、tuic、hysteria、hysteria2、ssh 和[协议常量](https://github.com/SagerNet/sing-box/blob/v1.12.14/constant/proxy.go)用于核对出站。应用外壳与内核的提交、许可和入口参见[历史索引](template-acceptance.md#客户端参考)，具体实验构建以[固定资产表](../lab/assets.json)和本轮记录为准。
- v2rayN [Hysteria2Fmt.cs 7.25.6](https://github.com/2dust/v2rayN/blob/7.25.6/v2rayN/ServiceLib/Handler/Fmt/Hysteria2Fmt.cs)及 v2rayNG [Hysteria2Fmt.kt 2.3.15](https://github.com/2dust/v2rayNG/blob/2.3.15/V2rayNG/app/src/main/java/com/v2ray/ang/fmt/Hysteria2Fmt.kt)用于分享格式，完整配置另以 [Xray 26.11.9](https://github.com/XTLS/Xray-core/tree/v26.11.9/infra/conf)解析、实拨为准。

## 工作区与复跑

外层为运行目录，无 Git 元数据。开始时 `diagnostics/public-release/Network_Monitor` 的 main、origin/main 都是 `1b4a10a0c8a5976ee1d1c0fb39220ebf2ddd2588`，工作树干净。在 `diagnostics/protocol-lab/work` 独立副本开发、提交。`diagnostics/protocol-lab/merged` 以同一基线逐文件比较，忽略 CRLF，保留 42 个部署差异文件，其中 9 个测试。涉及本机启动、采集、准入、订阅管理与服务、通知、页面和运维说明等，未与本次修改路径重叠。仅为测试拷贝所需源码、依赖和校验过的内核。未复制生产凭据、配置、数据库或本机 ops，未切换运行服务。

使用 Node 24.18.0、正常 Windows 账户、临时目录及本机 Git 的 OpenSSL。先按[准备步骤](chain-lab.md#复跑准备)建立空白实验环境。独立传输测试还需安装固定版 [ssh2](https://www.npmjs.com/package/ssh2/v/1.17.0) 到忽略的实验缓存，禁用安装脚本，单独用于测试接收器。以下使用已有的离线资产。

```powershell
node lab/prepare.mjs windows linux openwrt android --offline
$env:NM_SING_BOX = (Resolve-Path diagnostics/research/sing-box-1.12.14-windows-amd64/sing-box.exe).Path
$env:NM_XRAY = (Resolve-Path diagnostics/research/xray.exe).Path
$env:NM_TEMPLATE_KERNELS = '1'
node lab/protocol-check.mjs
node --test mihomo-kuma/test/protocol-export.test.mjs
node --test --test-concurrency=3 mihomo-kuma/test/*export*.test.mjs mihomo-kuma/test/*publication*.test.mjs mihomo-kuma/test/multi*.test.mjs mihomo-kuma/test/path*.test.mjs mihomo-kuma/test/subscriptions.test.mjs mihomo-kuma/test/protocol-wire.test.mjs
npm install --prefix ./diagnostics/research/ssh-test --ignore-scripts --no-audit --no-fund --omit=optional ssh2@1.17.0
node --test lab/sing-transport.test.mjs
npm run lab:windows
node --test mihomo-kuma/test/template-browser.test.mjs
npm test
```

在保留部署源码差异的副本中沿用同样的内核绝对环境变量，另跑一次 `npm test`。不要把实验脚本移到生产运行目录执行。Linux、路由器和标准 Android 的三版命令见[复跑步骤](template-acceptance.md#复跑及失败处理)。Android 使用[专用 AVD](chain-lab.md#android)，首次安装时才用 setup。下列 Mieru 实验默认保留失败断言。独立重跑时按需设置 `NM_NO_OUTAGE=1` 作为不注入故障的对照，或单独设置 `NM_RESTART_RECEIVER=1` 重启临时接收器。

```powershell
.\lab\android.ps1 start
try {
  $env:NM_ANDROID_MIERU = '1'
  node lab/android-run.mjs cmfa
} finally {
  Remove-Item Env:NM_ANDROID_MIERU,Env:NM_NO_OUTAGE,Env:NM_RESTART_RECEIVER -ErrorAction SilentlyContinue
  .\lab\android.ps1 stop
}
```

| 范围 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: |
| 修改前专项基线，按[模板基线](template-acceptance.md)的含 chain-client 命令 | 191 | 0 | 0 |
| 固定资产 SHA-256，Windows / Linux / OpenWrt / Android | 2 / 6 / 62 / 5 | 0 | 0 |
| 两内核 × 15 协议 × 三角色 | 90 | 0 | 0 |
| 协议字段、独立解析及负例 | 112 | 0 | 0 |
| 导出、发布、订阅、路径与 Mieru 实拨专项 | 283 | 0 | 0 |
| Windows 双跳实验 | 99 | 0 | 0 |
| 独立传输实验 | 32 | 0 | 0 |
| 浏览器单跑，含父项 | 28 | 0 | 0 |
| 最终开发副本全量，292.4 秒 | 898 | 0 | 0 |
| 最终隔离合并副本全量，325.9 秒 | 900 | 0 | 0 |

各套测试有重叠，不累计。模拟器和虚拟机另按上述实际场景记录，不在 Node 全量通过数里。CMFA 的 Mieru 常规刷新和无故障对照均有失败，失败后未到达该轮回滚，接收器重启对照通过。物理机、Apple 应用和提权启动未执行，不计作通过或自动测试跳过。
