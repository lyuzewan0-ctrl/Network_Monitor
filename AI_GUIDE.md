# Network Monitor 安装与排查指南

供协助安装的 AI 和维护者使用。用户入门见 [README](README.md)。如果只收到这份文件，先从[项目仓库](https://github.com/lyuzewan0-ctrl/Network_Monitor)获取与安装版本一致的源码和说明。

多客户端导出沿用原有采集与存储。协助升级前阅读[多客户端操作与回滚](docs/multi-client-export.md)和[链式验收与复跑](docs/chain-lab.md)，区分格式、内核、设备导入和实测流量。不得为适配新客户端擅自改变旧订阅的模板、策略或链接。

新目标的普通格式和链式格式可不同。服务端用 `clientFor(id, ordinary)` 取能力，发布前复核展开图、两跳引用、预览令牌和确认。模板不得给新链式目标引入 DIRECT 或原始前置出口。维持按实例独立保存的密文和上次确认设置。未经双跳实测的客户端要明示风险，不能沿用同内核其他版本的设备结论。实验室仅用隔离副本，禁止将真实订阅送入 lab。

## 先确认使用场景

- **新装普通监控**　按下方步骤操作。Windows x64 和 Node.js 24+ 即可起步，无需配置 PM2、桌面客户端、链式监控或系统网络监控。
- **已有部署**　先核对运行账户、端口、配置和进程。沿用已有目录，按[升级手册](mihomo-kuma/DUAL-PUBLICATION.md)备份和维护。不要覆盖本地配置、另启 PM2 守护进程或让两套采集器写入同一目录。
- **按需增加功能**　可参阅[订阅管理](mihomo-kuma/SUBSCRIPTIONS.md)、[链式监控与双目标发布](mihomo-kuma/DUAL-PUBLICATION.md)、[系统网络监控](proxy-sync/README.md)和 [Windows 后台运行](mihomo-kuma/BOOT-BACKGROUND.md)。生成或发布客户端配置前先确认用户选择的目标和策略。

让用户在本机页面填写订阅链接。不要索取或输出真实链接、令牌、节点地址、密文和生成的配置。排查时只报告缺失项、脱敏错误码和下一步。

## 首次启动普通监控

1. 在项目根目录确认 `node --version` 为 24 或更高。运行 `npm ci --ignore-scripts` 安装公共依赖。默认配置可直接使用。
2. 下载 [Concord v0.1.0+3（Windows x64 独立版）](https://github.com/concord-net/concord/releases/download/v0.1.0%2B3/concord-v0.1.0.3-x86_64-pc-windows-msvc.exe)，保留文件名放入 `mihomo-kuma/runtime/kernel/`。核对[内核校验表](#内核校验表)中的 SHA-256。
3. 在实际运行账户执行 `npm run doctor -- --require=subscriptions,collectors`。确认 Web 看板、订阅库、普通与链式采集均通过。单用 Concord 可以忽略 Mihomo、系统网络、通知脚本及 PM2 的缺失提示。
4. 在三个独立终端中，先执行 `npm run subscriptions`，等待订阅库初始化，再分别执行 `npm run ordinary` 与 `npm run web`。三个进程均需持续运行。
5. 引导用户打开[订阅管理](http://127.0.0.1:3012/subscriptions)，选择「普通 / 前置」来源，填入可直连的 HTTPS 链接，勾选「启用来源」，点击「保存订阅设置」。需要立即拉取时，点击「立即更新此订阅」。
6. **验收**时确认来源显示「已验证」且节点数大于零。[普通监控](http://127.0.0.1:3012/)应出现节点，随后「有效样本」随轮次增加。只完成环境自检时，应说明尚未验证实际采集。

## 出口地区与自动更新

新安装默认开启出口核验。普通节点和链式组合通过已核对的目标路径向 [ipify](https://www.ipify.org/) 查询出口 IP，再使用本地 DB-IP 免费数据库显示国家或地区、州省和城市，无需注册或配置 Token。数据不全时仅显示可用层级，地点为估计值。普通核验开关在「监控设置 → 地区与出口核验」，升级保留已保存的开关。

首次运行需要能访问 `download.db-ip.com`。下载器使用项目通用的 HTTPS 代理设置，按 UTC 月份更新，两个采集器共用 `mihomo-kuma/runtime/geo/dbip-lite.mmdb`。本地查询不会把出口 IP 发给 DB-IP。城市库压缩包约 60 MB，解压后约 125 MB，大小会随版本变化。后台先校验新库类型和月份，再替换现有文件。可在采集日志查看 `geo_database_ready` 或 `geo_update_failed`。没有城市库时可回退到国家库，已有 IPinfo Lite 凭据仅作备用。无须为安装提供任何地理定位密钥。

升级请重新运行 `npm ci --ignore-scripts` 安装 MMDB 读取依赖，并按现有部署方式重启采集器和看板。每个采集器会在内存中读取一份数据库，月更时新旧两份会短暂共存。PM2 配置已为普通和链式采集器分别预留额外 256 MiB 的重启阈值余量。[数据来源与许可](THIRD_PARTY_NOTICES.md)

## 常见问题

| 现象 | 排查顺序 |
| --- | --- |
| 自检报告 `vault` 或 `interface` 不可用 | 检查是否在实际 Windows 运行账户下执行。受限沙箱可能无法使用凭据保护或读取网卡。确认有可用的物理网卡和默认路由，参见[环境自检](PLATFORM.md)。 |
| 内核显示 `missing_or_unverified` | 检查文件路径、文件名和解压后 EXE 的 SHA-256。同版本的其他构建可能不同。 |
| 页面能打开，节点列表为空 | 确认订阅服务和普通采集器均在运行。检查来源是否启用、已验证且含节点。首次下载需要直连，页面「刷新」只重读状态。 |
| 只有观察榜，或数据长时间不变 | 检查「更多 → 采集诊断」。正式榜需要足够的样本和时间覆盖。先切到 6 小时窗口，查看有效样本是否在增长。 |
| 链式监控没有组合 | 检查前置、后置来源及普通监控历史。默认独立探索最多先选 5 个后置，每组目标 9 条，按普通池合格候选逐条复核补位，详见[容量设置](mihomo-kuma/POOL-CAPACITY.md)。 |

## 功能与入口

- 普通节点：采集、稳定性评分、FIFO 轮换、地区名额、手动排除和出口核验。
- 链式节点：前置/后置筛选、组合探测、独立轮换与历史。
- 系统网络：跟随 Windows 系统代理检测指定 HTTP/HTTPS 目标，支持超时、重试、状态变化通知和 15 天原始历史。
- [订阅管理](http://127.0.0.1:3012/subscriptions)定时更新前置、后置及模板。[发布订阅](http://127.0.0.1:3012/chain-export)管理探测内核、两套独立的筛选条件、策略、草稿、预览、自动发布和回滚。
- 按后置分组时，每条完整链路单独入组。两种内核均支持手选、Fallback、URL-Test 和 Load-Balance。Concord 的 Smart 还使用长期评分生成的 `policy-priority`。
- 页面：`http://127.0.0.1:3012/`；系统网络：`http://127.0.0.1:3012/connectivity`。

普通节点和链式节点使用独立内核探测，默认 Concord，可选 Mihomo。正式结果写入本项目 SQLite。系统网络独立检测，不会给普通节点或链式节点增加额外探测。

普通监控和链式监控支持 6 小时、24 小时和 1 周三个统计窗口。当前列表加载后，看板会依次预读其他窗口。切换时可先显示最近的统计结果，后台更新期间会标明所显示的窗口和统计时间。首次读取一周历史仍可能需要几秒。页面隐藏或暂停刷新时停止预读。浏览窗口不改变轮换周期，也不会触发额外探测。

## 环境与启动

生产部署支持 Windows x64，使用 Node.js 24+。路径、进程锁和平台接口已分离，macOS 和 Linux 尚未完成原生适配或实机验证。平台能力、测试范围和失败处理见[跨平台改造说明](PLATFORM.md)。

首次安装或从旧版升级时，在项目根目录安装公共依赖。旧安装即使已有 `webshare-sync/node_modules`，也需要执行第一条命令。系统网络监控单独安装第二组依赖。

```sh
npm ci --ignore-scripts
npm --prefix proxy-sync ci --ignore-scripts
npm run doctor
```

只使用看板或节点监控可以省略第二条命令。主监控不需要 Webshare 同步工具、桌面客户端或 PM2。按探测和发布需求安装[内核校验表](#内核校验表)中的独立内核。双目标导出需要两个内核。

自检默认以 Web 看板的依赖决定退出码。验证完整监控环境可运行 `npm run doctor -- --require=collectors,connectivity,subscriptions,mihomo,concord`。自检不启动服务，不测速，不读取真实凭据。

配置 `proxy-sync/monitor.config.json`（可从同目录的 `monitor.config.example.json` 复制）。新装从本机订阅页面录入 HTTPS 来源。已有运行目录和 `clash-chain.binding.json` 请保留。该绑定用于可选的 Verge 导入结果检查、旧版迁移、查找本机 GEO 数据等功能。正式采集与订阅下载无需命名管道。

### 本机安装参数

节点探测自动选择已连接且有默认路由的物理网卡，优先 IPv4，再按路由和接口跃点数之和从小到大选择。并列时可在本地配置指定网卡。采集器每轮重新选择出口，并在提交评分前复核；出口不可用、并列或已切换时跳过本轮评分。Windows 系统网络监控继续跟随系统代理。

需要自定义设置时，将根目录的 `network-monitor.example.json` 复制为 `network-monitor.local.json`，已有本地配置应保留并按需修改。后者已加入 `.gitignore`。可通过 `NETWORK_MONITOR_CONFIG` 指定另一份配置文件，该文件必须存在。相对路径均以项目根目录解析。

`network-monitor.config.cjs` 为 Node.js 服务、PM2 清单及 PowerShell 启动器提供统一配置。缺省使用 Web 3012、内部订阅服务 3013、只读订阅发布 3014。端口必须为 1–65535 的不同整数，服务继续绑定 `127.0.0.1`。修改端口后，应在现有后台会话内协调重启相关服务，并更新 Tailscale Serve 的转发目标和客户端订阅地址。

| 配置字段 | 用途与默认行为 |
| --- | --- |
| `ports.web`、`ports.subscriptions`、`ports.publication` | 三个服务端口，内部请求、Host 检查、链接生成和健康检查共用 |
| `probeNetwork.interfaceName` | 普通与链式节点的探测出口。默认 `auto`，也可填 Windows 物理网卡名称，例如 `以太网` 或 `WLAN`。修改后重启这两个采集器。 |
| `probeNetwork.kernel` | 安装默认值，缺省 `concord`，也可选 `mihomo`。页面选择优先，校验失败时报告采集异常。 |
| `installation.nodeExecutable` | Node.js 可执行文件，通常自动取当前 Node.js 路径，PowerShell 首次安装从 PATH 查找 |
| `installation.pm2Module` | PM2 包目录，优先查找本地安装，再查当前账户的全局 npm 目录 |
| `installation.pm2Home` | PM2 状态目录，默认使用 `PM2_HOME` 或用户目录下的 `.pm2` |
| `installation.account` | Windows 运行账户，默认当前账户，安装脚本要求由该账户执行 |
| `installation.userProfile`、`installation.appData`、`installation.localAppData` | 运行账户目录，安装时解析并保存，供开机任务使用 |
| `installation.clientMihomoExecutable` | Webshare 同步校验使用的客户端内核，默认位于 Program Files 的 Clash Verge 目录 |
| `installation.probeMihomoExecutable` | 可选的 Mihomo 探测与导出内核路径，使用下表指定的构建 |
| `installation.probeConcordExecutable` | 默认探测内核 Concord 的 Windows x64 独立程序路径。使用下文指定的构建和固定 SHA-256。 |
| `filters.excludedSourceIds` | 按客户端配置 UID 排除来源 |
| `filters.excludedSourceNames` | 来源名称、文件名或路径中的排除片段，忽略大小写 |
| `filters.excludedNodeNames` | 普通节点的完整名称排除列表 |
| `filters.ignoredNodeNameFragments` | 订阅解析时忽略的节点名称片段，忽略大小写 |

公开默认配置的私人排除列表为空。已有数据库中的排除规则继续保留，新增配置排除项会记录来源，后续修改配置可撤回这些配置项。通过页面维护的排除策略仍由现有存储管理。

旧版文件导入使用 `legacyChain.frontFile`、`legacyChain.backFile` 和 `legacyChain.manualGroup`。新导入可以指定稳定的 `frontSourceId`、`backSourceId`。已有加密来源快照优先沿用其中保存的 ID，移动文件后节点键和历史关联保持连续。当前链式服务使用统一订阅来源。

后台安装器会将解析后的账户和程序路径保存到本地配置，并让计划任务显式引用该文件。首次安装前应在目标账户中配置并保存五个 PM2 服务。已有开机部署应沿用原后台会话的维护流程。安装脚本会检查账户与 PM2 状态，保存原计划任务及凭据备份后再执行切换。

订阅 URL、节点凭据和服务令牌通过现有配置入口及 DPAPI 存储管理。发布网络信息沿用 `mihomo-kuma/publication-network.json`，监控目标与检测间隔沿用 `proxy-sync/monitor.config.json`。运行数据库、生成文件和备份仍采用现有目录布局。

已有 PM2 后台部署应保留现有单个守护进程与账户会话，使用 `mihomo-kuma/ecosystem.config.cjs` 管理五个服务。不要在交互会话创建第二个 PM2 守护进程。新环境可以按需启动独立进程。

```sh
npm run subscriptions
npm run ordinary
npm run chain
npm run web
npm run connectivity
```

每个命令是独立的长期进程。新装先启动订阅服务初始化统一节点库，再启动采集器和 Web 服务。空库等待来源配置，详见[订阅管理](mihomo-kuma/SUBSCRIPTIONS.md)。现有目录和服务名称 `mihomo-kuma`、`proxy-sync` 为保持路径、计划任务和历史兼容而保留。

## 内核校验表

独立程序默认放在 `mihomo-kuma/runtime/kernel/`，也可在安装参数中指定绝对路径。程序启动前检查固定 SHA-256，启动后核对 API 版本、节点清单和指定网卡。其他构建即使报告同一版本，也需另行评估兼容性。

| 内核 | 文件名 | SHA-256 |
| --- | --- | --- |
| [Mihomo v1.19.31](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.31) | `verge-mihomo-v1.19.31.exe` | `3a8a2d412e200407f3d5c96aedaa023898463295bc8ea5e0a2637d782a9b1f9d` |
| [Concord v0.1.0+3](https://github.com/concord-net/concord/releases/tag/v0.1.0%2B3) | `concord-v0.1.0.3-x86_64-pc-windows-msvc.exe` | `6ddccdbb94b4fb5de537ea2f649142a4fca306826711729fd099ef42cbb94d42` |

### 选择探测内核

普通、链式和下载测速使用所选内核。应用不再运行双内核配对采样，已保存的对比记录可继续查看。仅在需要检查两套内核的节点加载情况时，运行 `node mihomo-kuma/kernel-compare.mjs --check`。它逐个启动和关闭内核，只读检查节点清单，不发送测速请求。

Concord 此版本的 REST 接口不返回原生节点 ID 或前置拨号信息。应用使用实例内标识，检查两端节点是否存在，出口核验仍要求 TLS 和最终出站证据。完整双跳路径在本地双代理测试中验证。

首次升级需在原 PM2 会话让订阅、Web 和两个采集器加载新代码。此后在“生成链式配置”页选择探测内核并点击“应用探测设置”，普通与链式采集器各自从下一轮生效，沿用历史和轮换队列。选择“跟随安装配置”可撤销页面覆盖。原始订阅校验和下载后备使用探测内核，导出校验使用各自目标内核。系统网络检测仍跟随 Windows 系统代理。

Concord 从专用临时目录读取配置。启动期间对该目录设置仅运行账户和 SYSTEM 可访问的 ACL，文件以 Windows DeleteOnClose 方式打开，启动后立即释放并清理。校验出现行为变化警告或节点缺失即拒绝使用该实例。

## 规则方案与质量轮换

升级前阅读[规则与质量轮换](mihomo-kuma/RULES.md)。规则编辑和模拟在看板 /rules，设置由普通库管理，链式和导出共用。两池质量轮换默认自动执行，已保存的关闭或模拟状态保留。常规轮换按普通池容量或每个后置组各自容量的 3% 四舍五入，至少 1 条。链式常规轮换在组内排名、独立计时，下载质量仍按全池排名。旧阈值方案转为仅模拟，关闭状态保留。保留历史评估，取消内置质量冷却。部署时更新订阅服务、两个采集器及 Web 的同一版本代码。规则可能影响后续自动发布，核对时不要触发真实下载、改写订阅或发布。

## 数据与升级

升级前请阅读[双内核部署和发布手册](mihomo-kuma/DUAL-PUBLICATION.md)。现有 Mihomo 订阅地址、访问令牌和已发布内容继续有效。两个目标的自动发布均默认关闭。

- 普通历史：`mihomo-kuma/runtime/stability.sqlite`。
- 链式历史：`mihomo-kuma/runtime/chain.sqlite`。
- 系统网络历史：`proxy-sync/runtime/connectivity.sqlite`。
- [测速与质量](mihomo-kuma/QUALITY.md)使用独立的 `mihomo-kuma/runtime/quality.sqlite`。由 Web 服务负责调度，当前默认开启监控池定时测速。质量轮换默认自动执行，单独计时。交叉游标、采样地址、按来源覆盖、策略版本及统计选项位于版本 1 的附表。核对迁移前后原始样本和预算，按最终出口检查生效策略。升级初期新策略暂无样本属于正常情况，勿清库或强制轮换。只读端使用 quality-data.mjs，不能启动第二个调度器。变更后按 [测速升级与回滚](mihomo-kuma/QUALITY.md) 同步部署四项服务并核实自动发布计时、轮换及两池新轮次。升级前如存在该库，一并做 SQLite 在线备份。不要让两套 Web 调度器共用一个运行目录。
- 订阅/模板/访问令牌：`mihomo-kuma/runtime/*.dpapi`，不得公开。

升级前请备份本地配置、加密凭据和数据库，妥善保护访问权限。不要将真实订阅、已生成的配置或数据库上传到公共仓库。

## 验证

```powershell
# 跨平台接口、进程锁和最小安装
npm run test:platform
# 完整 Windows 回归
npm test
# 已有监控数据和统一订阅库时，额外执行本机双目标离线预检
node mihomo-kuma/verify-dual-export.mjs
node mihomo-kuma/inspect.mjs
```

全量测试使用合成数据及本机临时服务，完整覆盖需要两个固定版本的内核和 Git OpenSSL。请核对跳过数。离线预检只读取现有历史和订阅快照，输出汇总数据。浏览页面不会触发额外采集。独立采集器中断显示为采集异常，系统网络记录过期显示为过期。

## 隐私与安全

此仓库只包含源码、测试和示例，不分发探测内核、订阅链接、令牌、运行数据或个人绑定。提交问题或日志时请先移除节点地址、订阅参数、凭据和本机标识。管理和内部控制端口应仅限本机访问。

## 规则执行与兼容

参见[规则 API 和维护说明](mihomo-kuma/RULE-API.md)。兼容不含 run 的旧规则。内置下载质量分始终将有效失败计零。部署前在线备份四个数据库、源码、设置、加密凭据和已发布文件，校验副本。测试只在隔离数据上执行。检查监控边界、待复核名单、自动发布时钟及质量任务。代码回退前确认旧版能解析生效方案和待执行状态。
