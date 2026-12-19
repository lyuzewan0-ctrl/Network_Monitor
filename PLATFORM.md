# 平台支持与环境自检

当前完整部署和回归测试环境为 Windows x64、Node.js 24。macOS 和 Linux 已有路径解析、文件操作和进程锁的通用实现，尚未验证原生网络、凭据、内核或后台启动。请勿把 Windows 运行目录直接复制到另一台机器上作为新安装。

## 按功能安装

在项目根目录运行 `npm ci --ignore-scripts`。根目录提供 YAML 和 HTTPS 代理依赖，主监控无需安装 Webshare 同步工具。若要运行系统网络监控，再执行 `npm --prefix proxy-sync ci --ignore-scripts`。

| 功能 | 单独启动命令 | 运行条件 |
| --- | --- | --- |
| 管理看板和本地历史 | `npm run web` | 公共依赖和 Node 内置 SQLite。未启动的服务无法提供实时数据 |
| 订阅库和发布 | `npm run subscriptions` | 凭据保护。刷新校验需要所选探测内核，生成新配置需要对应的导出内核 |
| 普通节点采集 | `npm run ordinary` | 已初始化的订阅库、可用物理出口及校验通过的探测内核 |
| 链式采集 | `npm run chain` | 订阅库、普通历史库、可用物理出口及探测内核 |
| 系统网络监控 | `npm run connectivity` | 独立的代理依赖和系统代理读取能力。通知可选 |

新装使用独立终端按需启动。首次采集前先启动订阅服务，再启动普通、链式采集器。配置仍由 `network-monitor.local.json` 或 `NETWORK_MONITOR_CONFIG` 指定。新安装示例见 [README](README.md)。

已部署 PM2 的机器继续使用原有后台账户和五服务清单。无需另开一套进程。升级先安装根目录依赖，再在原后台会话按维护流程重新加载代码。原有数据库、凭据文件、发布令牌和端口不需要迁移。Windows 的进程锁名称与旧版保持一致。

## 自检

```sh
npm run doctor
node doctor.mjs --json
node doctor.mjs --require=collectors,subscriptions,connectivity,mihomo
```

默认以看板依赖为必需项。可用 `--require=` 增加表中的功能，多个名称用英文逗号分隔。缺少必需项或配置无法解析时返回非零退出码。JSON 中的 `missing` 按功能列出缺少的依赖，`checks` 给出每项结果。

| 自检名称 | 检查范围 |
| --- | --- |
| `web` | Node.js 版本、内存 SQLite、根目录依赖 |
| `subscriptions` | 公共依赖和临时随机数据的加密写入及解密 |
| `collectors` | 凭据保护、物理出口、页面覆盖或安装默认的探测内核与文件哈希 |
| `connectivity` | 系统代理、目标配置和代理依赖 |
| `mihomo`、`concord` | 对应的导出内核文件与哈希、凭据保护、公共依赖 |
| `notifications`、`pm2` | 通知脚本文件和 PM2 模块清单是否存在 |

自检在当前账户下执行，沙箱内和后台账户的结果可能不同。自检不会访问外部站点、读取真实凭据、启动内核、发送通知或连接 PM2。它不验证线上服务状态、已有密文能否解密、节点可用性或实际导出结果。

## 平台边界和失败处理

- `shared/` 提供原子写入、订阅解析、下载及校验工具。统一订阅下载保持独立路由。旧同步下载沿用显式代理环境变量，系统代理读取异常或存在未支持的 PAC 时停止。
- `platform/index.mjs` 选择运行时实现。`platform/windows/` 负责系统代理、物理网卡、DPAPI、私有目录权限、Concord 临时配置、通知和内核进程资源统计。Windows 专用的启动、迁移和维护脚本仍按原方式使用。
- 凭据保护不可用时拒绝写入。读取已有密文失败会报错，禁止生成空库覆盖原文件。系统代理不可读取时，系统监控记录未知状态。出口缺失、并列或切换时，不提交本轮节点评分。
- `platform/lock.mjs` 在 Windows 沿用命名管道。其他系统用本地 `runtime/locks/` 下的独立 SQLite 文件持有排他事务，进程退出后由操作系统释放。不要在服务运行期间删除锁文件或把锁目录放在共享网络盘上。
- `network-monitor.config.cjs` 按操作系统和 CPU 架构登记内核文件、API 版本及 SHA-256。自定义路径不能跳过校验。未登记的平台显示 `unsupported`。桌面客户端的历史版本兼容范围与独立探测内核的版本校验分开维护。

## 测试

在安装根目录依赖后运行 `npm run test:platform`。覆盖 macOS、Linux 路径模拟、适配器缺失、代理策略、内核校验、进程互斥及最小看板安装。测试通过临时目录和本地回环端口验证，不依赖生产数据。

完整 Windows 回归使用 `npm test`，还需要系统监控依赖、两个指定内核、Git OpenSSL 和可用的 Windows 安全组件。Webshare 客户端集成测试另需 Clash Verge。注意核对跳过数。模拟测试不能替代原生 macOS 或 Linux 验证。
