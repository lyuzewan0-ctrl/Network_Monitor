# 多客户端导出开发与隔离验收

> 历史记录，描述 d8ea8ae 及以前的普通客户端适配。当前链式能力、测试计数和限制见[链式实验室与验收](chain-lab.md)及[最新兼容性表](multi-client-export.md#链式客户端兼容性)。

## 基线与顺序

源码基线 main 7ae81bc，Node.js v24.18.0，Windows x64。发布仓库与外层运行目录分离。仅在干净源码仓库开发，不同步覆盖外层未发布的桌面集成或本机配置。使用临时目录、测试令牌、合成证据及回环服务。

```powershell
node --test --test-concurrency=3 mihomo-kuma/test/*export*.test.mjs mihomo-kuma/test/*publication*.test.mjs mihomo-kuma/test/path*.test.mjs mihomo-kuma/test/subscriptions.test.mjs
```

沙箱内凭据保护和受限文件测试失败，原 Windows 用户隔离复跑 127/127，通过普通、链式、两内核、默认和命名订阅基线。未运行生产预检。

1. 共享目标能力、选线结果与格式边界，锁定旧版行为。
2. 离线场景、纯模板、转换和版本缓存。
3. 依次验证双内核、移动端和 URI、路由器与 Android、原生配置、其余节点资源。
4. 补全预览、确认、发布与界面，运行隔离端到端及全套回归，更新文档并核对提交。
## 最终结论

2026-12-21 在原 Windows 用户的隔离副本，设置 NM_SING_BOX 指向核验后的测试构建并运行 `npm test`。**642 项通过，失败 0，跳过 0，耗时约 122 秒**。回归范围内未发现未修复的既有失败或新增失败。初次沙箱运行的凭据保护和内核临时目录问题在正常账户下未复现。开发中修复的主要问题包括 V3 DNS 组名失配、测试进程的配置缓存导致随机端口冲突、回滚折叠项定位，以及自动更新新增风险先进入名单确认的问题。最终 `git diff --cached --check` 通过。以上数字只统计已运行的自动化测试，设备实测未计入。

## 设计与证据

- `export-clients.mjs` 记录稳定目标、格式、协议与校验能力，随 export-state 返回。旧探测内核和两个桌面目标的预检清单独立。客户端版本字段表示目标语法或基准内核，无法识别远端设备实际版本。
- `ordinary-export.mjs`、`export-selection.mjs` 继续负责选线。模板组装后由 `export-plan.mjs` 表达节点定义、已选路径、出口、组、规则、DNS 和依赖。`export-nodes.mjs`、`export-native.mjs` 按格式编码，原 YAML 继续走原有校验器。
- `export-scenes.mjs` 为本地有序规则，`template-library.mjs` 负责受限获取、纯模板、V2/V3、转换、版本和规则快照。原始节点订阅的严格解析条件未放宽。
- `export-manager.mjs` 将风险确认与预览绑定，保留编辑版本检查与桌面路径字段。自动发布遇到新增风险、固定项丢失、旧版模板的关键规则改变时保留上版。具备新版本绑定的模板按确认的摘要查找。
- `subscription-service.mjs`、`publication.mjs`、`stability-server.mjs` 复用现有命名订阅、加密记录、发布事务和条件下载。新增目标按需打开，不写桌面默认 YAML。旧版双目标的运行配置、密钥、进程和数据库未接触。
- `stability-web/export.html`、`export.js`、`export-tools.mjs`、`export.css` 与 `tree-ui.mjs` 接入客户端、场景、模板和版本、预览、跨设备二维码和指定订阅加入导出。

### 参考资料

开发时使用 GitHub 比对 [妙妙屋基线](https://github.com/iluobei/miaomiaowu/tree/c60e03b6f38d00cbadb3b1ebd3a3a4446fe6d1a6) 与 main，结果 ahead_by 为 0。核对两份 rule_templates YAML、embed.go 的保留已有文件逻辑、configs/proxy-groups.json、template-presets.ts 与 internal/handler/subscription.go。自编业务域名与规则，采用独立版本、按需预设和显式能力判断。未照搬第三方转换器或用改后缀替代格式转换。许可说明见 [THIRD_PARTY_NOTICES](../THIRD_PARTY_NOTICES.md)。

| 范围 | 核对依据 |
| --- | --- |
| 既有目标 | [Mihomo 与 Verge](../mihomo-kuma/MIHOMO-SOURCE.md)、[Concord 与 FlClash](../mihomo-kuma/CONCORD-SOURCE.md)、固定构建及隔离代理 |
| URI 和第一批 | [SIP002](https://github.com/shadowsocks/shadowsocks-org/blob/master/docs/doc/sip002.md)、[Shadowrocket 社区手册](https://github.com/LOWERTOP/Shadowrocket)、[Stash 协议](https://stash.wiki/proxy-protocols/proxy-types)与[策略组](https://stash.wiki/proxy-protocols/proxy-groups) |
| 第二批 | [OpenClash](https://github.com/vernesong/OpenClash)、[Clash Mi](https://github.com/KaringX/clashmi)、[Clash Meta for Android](https://github.com/MetaCubeX/ClashMetaForAndroid) 的内核与覆写说明 |
| 第三批 | [Surge 参数](https://manual.nssurge.com/policies/parameters.html)、[手选组](https://manual.nssurge.com/policy-groups/select.html)、[sing-box 拨号字段](https://sing-box.sagernet.org/en/docs/configuration/shared/dial/)、[路由动作](https://sing-box.sagernet.org/en/docs/configuration/route/rule_action/)、[1.12.14](https://github.com/SagerNet/sing-box/releases/tag/v1.12.14) |
| 第四批 | [Loon 节点文档](https://nsloon.app/docs/Node/)、[Quantumult X sample.conf](https://github.com/crossutility/Quantumult-X/blob/master/sample.conf)、[v2rayN](https://github.com/2dust/v2rayN)、[v2rayNG VlessFmt](https://github.com/2dust/v2rayNG/blob/master/V2rayNG/app/src/main/java/com/v2ray/ang/fmt/VlessFmt.kt) |

网页手册和社区样例仅为语法参考，未固定的客户端版本仍待设备复验。[逐客户端能力与排错](multi-client-export.md#客户端兼容性矩阵)列出每个目标的证据与上限。

## 隔离测试

| 阶段 | 实际结果 |
| --- | --- |
| 目标与导出计划 | 新能力、旧目标 UI 和自动发布测试 21 项通过。未知目标、错误格式和版本均被拒绝 |
| 模板和双目标 | 相关基线加模板测试 133 项通过。独立读取指定提交的两份 V3，将文本交给解析和组装函数。Redir-Host 首次暴露 DNS 旧组名，限定映射并复验后两份各生成 17 组、25 条规则，未解析引用与残留占位符均为 0。未请求其外部规则或 GEO，未计为整份内核或真机通过 |
| 四批客户端 | 新增专项测试逐批累计 9、12、14、18 项通过，随后增加迁移、转换、权限边界及失败用例。OpenClash、Clash Mi、CMFA 的离线生成样例均经指定 Mihomo 校验。两内核的全功能场景分别验证 Fake-IP 与 Redir-Host |
| 原生 JSON | 校验官方 sing-box 1.12.14 windows-amd64 压缩包 SHA-256 为 `aa57fe949c34bcb8f48cc9335e9af0f0f78c94e5bbe542ee00a26c7e3a3d7cd1`，测试通过标准输入执行 `sing-box check -c stdin`，含 selector、路由动作、WS、TLS 与 IPv6。二进制仅存开发忽略目录 |
| 发布与回滚 | 12 个新增客户端逐个经过 Web、控制服务、私网只读和模拟公网入口，核对 MIME、文件名、304、独立密文、重启、重命名及重置。测试端口用 127.0.0.1 随机分配，无真实 Funnel。模拟旧记录保留原字节、历史、草稿和计划。自动失败保留旧版 |
| 浏览器 | Playwright 启动独立无头 Chrome，页面只放行回环测试站和本地 blob。390 px 视口创建 Shadowrocket 命名实例、选择合成节点、预览、发布、下载、Base64 回读、jsQR 本机反解核对测试 URL、更新和回滚。桌面宽度切到 sing-box，复制场景、保存 Clash 模板、生成独立转换副本并发布 JSON。无真实二维码、页面截图或令牌入库 |
| 链路 | 双内核在本机 HTTP 代理上以逐跳套接字证据验证实际拨号。Fallback 路径经过 f1/b1，前置故障转 f2/b1，全部前置失效不能到达目的端，恢复后回切。覆盖多后置、Smart 权重、失效和出口变化保护。仅限本机合成流量 |

### 复跑命令

```powershell
node --test mihomo-kuma/test/multi-client.test.mjs
node --test --test-concurrency=3 mihomo-kuma/test/path-kernels.test.mjs mihomo-kuma/test/multi-browser.test.mjs mihomo-kuma/test/multi-publication.test.mjs
$env:NM_SING_BOX=(Resolve-Path diagnostics/sing-check-1.12.14/sing-box-1.12.14-windows-amd64/sing-box.exe).Path
npm test
git diff --check
```

在新的干净副本需要先安装 npm 依赖、固定内核、Git OpenSSL 和 Chrome 或 Edge。可将环境变量指向另外核验过的相同 sing-box 构建。未指定时 JSON 测试只做内部断言。缺少 Windows、浏览器或内核时检查 skip。不要把这些测试指向在线订阅或运行数据库。

### 仍须现场验证

所有设备 App、真实路由器、供应商线路与 Tailscale 端到端访问待验。未用真实凭据校验。代理客户端可能覆盖端口、DNS、规则或策略。内核能解析不能作为设备兼容保证。未对新增客户端启用链式发布。未执行部署、服务重启、历史迁移或公网配置。上线和回滚按[维护清单](multi-client-export.md#升级和回滚)另行确认。
