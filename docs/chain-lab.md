# 原生链式导出与隔离实验室

最新模板版本见[逐客户端验证与证据](template-acceptance.md)。下文保留上一轮链式基线及实验室复跑方法。

## 基线与实施顺序

基线为发布仓库 main 的 d8ea8ae，外层运行目录另有桌面和采集改动，不覆盖或带入提交。Windows 11 x64，Node.js 24.18.0，20 个逻辑处理器，约 31 GiB 内存，开始时空闲约 10 GiB。Hyper-V 管理接口不可用，已安装 WSL2 Ubuntu。

```powershell
node --test --test-concurrency=3 mihomo-kuma/test/*export*.test.mjs mihomo-kuma/test/*publication*.test.mjs mihomo-kuma/test/multi*.test.mjs mihomo-kuma/test/path*.test.mjs mihomo-kuma/test/subscriptions.test.mjs
```

修改前由 Windows 正常账户运行，165 通过，0 失败，0 跳过，约 59 秒。先核对客户端语法和安全边界，再扩展共享链路计划、原生编码与发布确认，随后进行逐跳故障、订阅和浏览器验证，最后全量回归并记录各客户端的限制。

## 本轮验收

[逐客户端矩阵与使用步骤](multi-client-export.md#链式客户端兼容性) · [实测日志节选](chain-evidence.txt) · [升级和回滚](multi-client-export.md#升级和回滚)

本轮在 14 个已有目标中开放 12 个完整链式目标。8 个目标有真实内核 TCP 双跳证据，涉及 Mihomo、Concord、sing-box 和 Xray 四种内核。5 个目标另有虚拟环境中运行客户端或订阅组件的双跳证据，其中包括命令行 sing-box、OpenClash 订阅脚本和指定内核。Clash Mi Linux 应用只验证到导入。4 个 Apple 客户端限项目格式验证，未在 Apple 系统运行。通用节点和 Quantumult X 不开放链式。没有物理真机或真实公网线路结果。

| 运行范围 | 实际结果 | 证据边界 |
| --- | --- | --- |
| Windows 正常账户，Node 24.18.0 | npm test 共 673 项通过，0 失败，0 跳过，149.5 秒。lab:windows 另跑 92 项全通过 | 两次含重复用例，不累加。使用合成监控历史、出口证明、临时密文和测试令牌 |
| 导出管理器 | 10 个新增目标均验证首次确认、拒绝错误确认、过期、重启、前置改名、评分变动、丢失组合、出口 IP 改变和回滚 | 23 项逻辑测试还覆盖多后置、指定组合、自由搭配边界、别名冲突、非法字段、丢失核验及模板转换 |
| HTTP、DPAPI、无头 Chrome | 每个新目标分别读本机和模拟公网入口，检查 MIME、文件名、ETag、普通令牌隔离及重启。390 像素宽度从界面创建 Shadowrocket 命名实例，取消再确认、下载、改变策略、更新和回滚。检查 v2rayNG 单路径界面 | 临时回环 HTTP，不启动真实公网入口。二维码的编码、解码和隐藏沿用原有普通实例浏览器回归 |
| Windows 实际内核 | 两个旧目标验证手选、Fallback、URL-Test、Load-Balance，Concord 另测 Smart。新增 6 个目标均跑通 f1/b1、全路径不可用、更新 f2/b1、回滚 f1/b1 | 三种嵌入式 YAML 另测无重启前置自动切换。sing-box 通过测试专用本机 API 实测手选 f1 → f2 → f1。发布文档不带该 API |
| OpenWrt 24.10.5 x86/64，QEMU | OpenClash 0.48.002 的 openclash.sh 从回环源拉取三个版本，每版比较文件后由 Linux Mihomo 1.19.31 实拨，初版 Fallback 切换和全部失效通过 | 镜像无网卡，-snapshot。Ruby 3.3.14。测试添加本机 mixed-port，未测防火墙、LuCI、透明路由或重启后自启 |
| Ubuntu 24.04.4，WSL2 | 在三个新建虚拟桌面中分别导入初版、更新、回滚。v2rayN 7.25.6 从隔离剪贴板导入完整 JSON，选中并重载，由自带 Xray 26.10.10 实拨。sing-box 1.12.14 先 check 再补入站实拨 | 各版分别启动。v2rayN 的在线订阅和原地刷新未测。Clash Mi 1.0.34.2003 经安装链接导入三份远程配置，逐字节一致。关闭 TUN 后仍弹出 sudo 授权框，未输入凭据，未计应用内双跳 |
| AOSP API 33 x86_64，WHPX | CMFA 2.11.38 和 v2rayNG 2.3.15，真实 APK、UIAutomator、应用服务和本机端口。两者均完成订阅导入、启动、全故障、刷新、回滚，CMFA 另实测运行中 Fallback | 通过应用监听的代理口注入请求。CMFA 开启时回环更新不可靠，两款都采用停止代理后刷新再启动。未测其他应用的 VPN 透明接管、后台定时器或蜂窝网络 |

### 如何解读证据

- 独立的回环 HTTP CONNECT 服务 f1、f2 只接受指向 b1 的拨号。b1 只转发到测试目的端。接收端按活动 TCP 对端端口关联上游转发 socket，目的端给业务请求返回 X-Test-Route。健康探测不作为业务成功证据。Windows 与 Android 使用 [Node 夹具](../mihomo-kuma/test/path-wire-fixture.mjs)，Linux 和 OpenWrt 使用 [C 夹具](../lab/witness.c)。
- 断开前置通过返回 503 实现。全断时要求请求失败且观察到前置拒绝，跳过前置到达 b1、直接到达目标或访问错误的下一跳均失败。Android 新系统与 v2rayN 可能产生后台连通性检查。已确认两跳后请求其他 80/443 目的地的连接由夹具关闭并单独计数，没有向外转发。Linux 每版记录 10 次此类拦截。不能据此推断所有应用和系统流量均受保护。
- 合成历史有两个前置、同一个后置。初始首选 f1，撤销 f1 排名资格后用正式自动发布代码生成 f2 版本，再调用正式回滚并比较字节。出口变化另在管理器中将证明从 192.0.2.8 改到 192.0.2.9，断言自动更新失败、旧字节和链接保持。未对真实运营商改 IP。固定的是后置身份，供应商在旧客户端连接时更换 IP 无法被服务端即时截断。
- [日志节选](chain-evidence.txt)从各次实际运行按测试名和固定标记筛出，省略账户、地址、命令路径和后台噪声。OpenWrt 最左列为相邻重复行计数。Linux 的两条 X-Test-Route 分别对应 sing-box 和 v2rayN。所有实拨使用 HTTP 前置和 HTTP 后置，TCP 为本轮覆盖范围。格式支持的其他协议、TLS、UDP、DNS、IPv6 与特定设备覆写仍须单测。

## 复跑准备

测试机为 Core Ultra 7 265K，20 线程，C 盘开始约 195 GiB 空闲。检测到 Windows Hypervisor Platform 可用，复用已安装的 Ubuntu WSL2。未开启 Hyper-V、改系统代理、动宿主防火墙或重启机器。建议各环境依次运行，预留 12 GiB 磁盘和约 6 GiB 可用内存。没有对应环境时可单独运行其他目标。

仅在独立源码副本执行。不要复制生产 runtime、数据库、订阅文件、用户主目录、真实二维码或本机配置。根目录运行 PowerShell 7，Node.js 24+，Windows 自带 curl.exe、tar.exe。按 [AI 指南内核校验表](../AI_GUIDE.md#内核校验表)准备两个可信 Windows 构建到副本的 `mihomo-kuma/runtime/kernel/`，保持表内文件名与 SHA-256。使用正常 Windows 账户运行 DPAPI 和 ACL 测试。浏览器测试需标准路径的 Chrome 或 Edge。

```powershell
npm ci --ignore-scripts
npm run lab:prepare -- windows
npm run lab:profiles
npm run lab:windows
$env:NM_SING_BOX = (Resolve-Path diagnostics/research/sing-box-1.12.14-windows-amd64/sing-box.exe).Path
$env:NM_XRAY = (Resolve-Path diagnostics/research/xray.exe).Path
npm test
```

可独立选择 windows、linux、openwrt、android 或组合下载。依赖索引 [assets.json](../lab/assets.json) 固定来源和 SHA-256，prepare 只写忽略的 diagnostics/research，校验后本地解包，不执行安装器。缓存齐备可追加 `--offline`。这次已验证 2 个 Windows、6 个 Linux、62 个路由环境、5 个 Android 资产。网络不稳定或上游替换旧包时，可将同摘要文件按索引键名放入缓存，再离线准备。遇到哈希冲突应核对上游，禁止跳过校验。完整验证要求查看跳过数，未提供内核、DPAPI、浏览器或外部二进制时部分用例可能跳过。

### WSL2 与 OpenWrt

Ubuntu 24.04 普通用户需允许非特权用户与网络命名空间，提供 gcc、libc6-dev、iproute2、util-linux、Python 3.12、python3-gi、GTK 3、D-Bus、gnome-keyring、X11 运行库、xkb-data、x11-xkb-utils、curl、e2fsprogs 和 qemu-system-x86。脚本将 Xvfb、xdotool、libxdo3 与客户端 deb 解到临时文件系统。WSL 按当前 Windows 工作目录启动，路径应落在独立仓库。

```powershell
npm run lab:prepare -- linux openwrt
npm run lab:profiles
wsl.exe -d Ubuntu --exec bash lab/linux.sh
wsl.exe -d Ubuntu --exec sh lab/openwrt.sh
```

Linux 脚本清空继承环境，使用只含 lo 的网络命名空间、临时 HOME、独立 Xvfb、D-Bus、剪贴板和 PID 空间。各版本限时 115 秒，查找三条 NM_DESKTOP_PASS。GUI 操作坐标绑定英文版本和 1280×900。该隔离用于网络与应用状态，不能用于执行不受信任的程序。OpenWrt 仅使用临时镜像，优先可用的 KVM，否则用 TCG。180 秒超时，检查 NM_ROUTER_PASS 和 NM_ROUTER_END 0。禁止单独在真实路由器上运行 router-test.sh。

### Android

使用 [Google SDK 许可](https://developer.android.com/studio/terms) 允许的环境。模拟器 37.3.10、platform-tools 37.0.3、AOSP API 33 r02，2 个虚拟处理器、2 GiB、英文 720×1280。专用 ADB 服务端口 15037，模拟器 5576/5577。启动前检查端口，固定校验 nm-isolated 名称。不连接真机，不清空已有 AVD。首次执行以下命令，已完成初始化的同一 AVD 下次将两行 setup 替换为 `npm run lab:android`。

```powershell
npm run lab:prepare -- android
.\lab\android.ps1 start
try {
    node lab/android-run.mjs cmfa setup
    if ($LASTEXITCODE) { throw 'CMFA failed' }
    node lab/android-run.mjs v2rayng setup
    if ($LASTEXITCODE) { throw 'v2rayNG failed' }
} finally {
    .\lab\android.ps1 stop
}
```

模拟器启动完成后关闭 Wi-Fi、移动数据和私密 DNS，复跑前检查路由。仅通过 adb reverse 暴露合成服务的 18901–18905，使用随机回环端口转接客户端监听器，结束时移除映射。模拟器启动阶段不等同物理断网，不能依赖模拟器 HTTP 代理参数作为防火墙。本次首次设置用分步 UI 指令实跑，随后以组合命令复跑同址更新和回滚。设备速度或弹窗差异可用 `node lab/android-run.mjs cmfa screen` 查看专用模拟器界面。CMFA 选 New Profile，Override 中设 Mixed Port 7890。v2rayNG 选 import sub，更新时勾选 Update subscription 并关闭自动测速。不要在已导入的 AVD 重复 setup。

## 设计依据与版本风险

- [妙妙屋基线](https://github.com/iluobei/miaomiaowu/tree/c60e03b6f38d00cbadb3b1ebd3a3a4446fe6d1a6)调研时与 main 比较无差异。核对 internal/handler/subscription.go、Loon 模板及 [mmwX 插件的 Loon 输出](https://github.com/mmwx-group/mmwX-plugins/blob/2224bc821018db06b3e150846cfd26b6e562de92/proxyparser/substore/loon_config.go)。仅参考分层和引用语义，沿用项目的 V3 与 ACL4SSR 转换、版本绑定和加密模板库。
- Shadowrocket 未找到能保证所有版本识别链路的公开官方字段规范。[社区手册](https://github.com/LOWERTOP/Shadowrocket)和[原生配置实例](https://github.com/hellodword/nixos-config/blob/3f259a35c7ef1f98fb5fe6915c764795d84f1574/scripts/vps/clients.py)提供参考。另有 [sub-proxy](https://github.com/qinhua/sub-proxy) 使用 dialer-proxy，[社区手动方案](https://github.com/FlameMida/Shadowrocket-chain-auto)依赖设备的「代理通过」。本轮只生成 chain= 引用并要求首选拒绝，不能保证客户端采纳该字段。详见[手机核对步骤](multi-client-export.md#shadowrocket-固定出口操作)。
- [Stash 拨号代理](https://stash.wiki/proxy-protocols/dialer-proxy)、[Surge 策略参数](https://manual.nssurge.com/policies/parameters.html#proxy-chain)、[Loon 节点文档](https://nsloon.app/docs/Node/)分别对应 dialer-proxy、underlying-proxy 和独立链定义。[Quantumult X 样例](https://github.com/crossutility/Quantumult-X/blob/master/sample.conf)中未确认可用的完整链路表达。没有用其他客户端代替这四者做认证。
- [Mihomo](https://wiki.metacubex.one/config/proxies/dialer-proxy/)、[Concord](https://github.com/concord-net/concord)、[OpenClash](https://github.com/vernesong/OpenClash)、[Clash Mi](https://github.com/KaringX/clashmi) 与 [CMFA](https://github.com/MetaCubeX/ClashMetaForAndroid)按各自原生配置、实际安装链接、模块和脚本核对。保留原两套桌面目标的模板与本机设置，新 YAML 不接管 App 端口、密钥和 TUN。
- [sing-box 连接字段](https://sing-box.sagernet.org/en/docs/configuration/shared/dial/)用于 detour。按 [Xray sockopt](https://github.com/XTLS/Xray-core/blob/v26.11.9/infra/conf/transport_sockopt.go) 和[出站配置](https://github.com/XTLS/Xray-core/blob/v26.11.9/infra/conf/xray.go)采用 dialerProxy，避免已经移除的 proxySettings。核对 [v2rayN](https://github.com/2dust/v2rayN/tree/7.25.6) 的 CoreConfigHandler 和 [v2rayNG](https://github.com/2dust/v2rayNG/tree/2.3.15) 的 CustomFmt、AngConfigManager。二者使用独立完整 JSON，旧链接仍返回原节点格式。
