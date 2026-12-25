# FlClash Monitor 3.2.0 · Windows x64

正式版可从普通或链式页的标题菜单选择「管理监控池」，直接打开本机看板中的相应管理窗口。使用当前端口和同一份监控数据。只读预览版隐藏此入口。

本地构建基于 [FlClash v0.9.6](https://github.com/concord-net/FlClash/tree/v0.9.6) 和原生 Flutter / prism_ui。界面随 FlClash 主题变化。需要配套运行 Network Monitor 的本机服务。程序包不含监控数据库、订阅、令牌、运行配置或 Node 服务。增强构建未经官方签名，供本机测试。请保留原版安装和现有数据备份。

## Language and safe preview

The full client uses FlClash's language setting. The preview follows the system locale. Run the preview with --en or --zh-CN to override it. The preview reads local monitoring data, never starts a proxy core and does not apply changes. Keep screenshots private. Use the optional -WithConnectivity build for the Network tab. See [the installation guide](../../docs/INSTALL.en.md) when building from source.

## 后台与选装功能

应用和网页共用同一套 Network Monitor 服务。默认经 `127.0.0.1:3012` 读取普通和链式监控、历史、草稿和发布状态，完整增强版经 `127.0.0.1:3014` 获取已发布的本机配置。修改优选草稿、自动优化和来源会影响网页看到的同一份数据。切换当前配置或代理组成员只作用于本机 FlClash。

3.2.0 默认构建不包含「系统网络」页面、趋势图或相关轮询。普通监控、链式监控和优选都不需要安装 `proxy-sync`。已有的系统网络采集、通知和历史记录保持独立，仍可通过 [Web 页面](http://127.0.0.1:3012/connectivity) 查看。要在客户端显示这项功能，单独部署该采集器，在构建、预览自测和打包时分别加 `-WithConnectivity`。带 `-connectivity` 后缀的版本会额外显示系统网络目标及其延迟记录。两种版本都不会安装、启动或停止采集器。

## 先看效果

选择文件名带 `preview` 的压缩包，完整解压到单独的目录，运行其中的 `FlClash.exe`。也可直接启动项目下的 `flclash/dist/Monitor-3.2.0-preview/FlClash.exe`。

- 此版允许和官方版同时打开。预览入口编译时启用 SAFE_MODE，跳过正式客户端初始化、配置数据库、代理内核和系统代理控制。只读访问本机服务，界面显示真实监控数据，请避免公开截图。
- 「线路监控」显示普通、链式、历史。「配置」直接打开智能优选，可以试调页面选项。调整只在窗口内生效，不能预览发布差异、应用配置、写入来源或切换节点。
- 「代理」按普通监控结果展示只读原生卡片。「仪表盘」预览普通和链式线路最近 24 小时的在监、可排名和已核验数量，无法读取正式版当前选项。「工具」直接打开监控设置。
- 关闭预览不影响原版。预览跟随系统语言与明暗模式。启动参数 `--en` 和 `--zh-CN` 可指定预览语言，完整版沿用 FlClash 语言设置。

## 使用完整增强版

先退出正在运行的官方 FlClash 或旧增强版，再启动 `flclash/dist/Monitor-3.2.0-win-x64/FlClash.exe`。不要覆盖原安装目录或混用两个版本的文件。完整增强版沿用上游用户数据目录和网络设置，启动可能恢复既有代理状态。切回原版时先退出增强版，已保存的订阅仍在客户端配置列表里。

1. 侧栏进入「线路监控」。可以搜索、切换 6 小时、24 小时和 7 天窗口，查看线路详情与轮换记录。风险分越低越好。在线率按有效样本计算，下载均速独立取最近一天的同版本测速，缺测留空。界面约每分钟刷新一次。
2. 仪表盘显示当前代理组选中的线路和对应的监控指标。分流模式下，不同请求可能走不同组。代理卡片按已发布别名、唯一名称和稳定后缀匹配，重名或版本失效时可能没有指标。只在可手选的可见组中提供切换，操作前确认。
3. 「配置 → 智能优选」分别编辑普通和链式策略。窄窗口从「配置」标题菜单打开。普通支持按地区、全局、手动选择，链式支持按后置独立优选、固定路径和自由组合。点「固定与排除」管理成员、路径与后置排序。高级选项可调整 Smart 权重。复用已有模板，导入新模板和跨设备分享保留在独立 Web。
4. 「预览变更」会保存服务端草稿。核对增删、调整、错误、入选项目，再点「应用配置」并确认。只发布对应的 Concord 版本，校验发布指纹和配置内容，按完整本机订阅地址复用或新建配置并选中。多个同地址配置会阻止自动覆盖。发布令牌轮换后会另建配置。切换可能影响现有连接，未运行的内核不会因此被启动。
5. 若已发布但客户端未确认应用，在「历史」选择「同步已发布版本」。回滚恢复上一个发布版本并关闭自动优化。自动优化沿用上次已发布策略，客户端按其订阅周期更新，发布和客户端刷新分开进行。
6. 「工具 → 监控设置」查看来源、刷新或调整更新周期。将已有 FlClash HTTPS 订阅用于普通 / 前置或后置，需要空槽、明确确认且服务已支持保护性写入。不会创建槽位、自动覆盖已有来源或导入本机发布链接。服务保存独立副本，后续修改 FlClash 订阅地址不会自动改动监控来源。

本机端口取自构建时项目配置。默认 Web 端口 3012，发布端口 3014。迁移后可以改包内 `Monitor/port.txt` 和 `Monitor/publication.txt`，只写十进制端口数字。请求直连 IPv4 回环地址并拒绝重定向。已有后台保持运行时可以先预览。新的空槽绑定检查、已发布别名和编辑版本检查需要原订阅服务在下次正常启动时加载更新后的源码。不要在同一数据目录并行启动第二套服务。

## 开发和验证

在 Network Monitor 仓库根目录用 PowerShell 7 执行。需要 Node.js 24、Git、已安装的 FlClash 0.9.6 Windows x64 和对应的 Flutter 3.50.2。准备脚本使用 diagnostics 下独立的 FlClash 源码检出、SDK 与 Dart 包缓存。已缓存时可给准备脚本加 `-Offline`。本地管线严格校验上游版本、原生运行时与引擎，复用已安装的 Windows runner、Rust、内核及静态资源，仅重新编译 Dart AOT。升级上游时先复核插入位置、依赖和哈希，重新跑回归。

```powershell
./flclash/native/prepare.ps1
npm test
./flclash/native/check.ps1
./flclash/native/build.ps1 -Preview
./flclash/native/smoke.ps1
./flclash/native/build.ps1
./flclash/native/package.ps1 -Preview
./flclash/native/package.ps1
```

`smoke.ps1` 需要本机服务在线且预览窗口已关闭，仅启动自测预览并等待它退出。针对本机缺少 Rust 和 Go 编译工具链的情况，测试脚本仅在测试时关闭诊断检出中的原生构建钩子，结束后恢复。归档脚本逐个检查白名单文件并生成 SHA-256 清单，不覆盖已有发布包。上游许可见包内 FlClash-LICENSE。
