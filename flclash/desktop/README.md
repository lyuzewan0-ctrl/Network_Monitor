# FlClash Monitor 2.0.0 · Windows x64

在 FlClash 0.9.6 中打开整个 Network Monitor。监控服务、采集内核、数据库和发布计划仍由 Network Monitor 管理，关闭客户端不会停止后台采集。这是基于上游源码编译的本地增强版，未由 FlClash 官方发行或签名。

## 运行

1. 确认 [Network Monitor 看板](http://127.0.0.1:3012/) 可打开。已有后台的电脑沿用现有服务。首次部署请先按[项目说明](https://github.com/lyuzewan0-ctrl/Network_Monitor#快速开始)配置独立后台。
2. 解压整个客户端目录。通过托盘退出正在使用的官方 FlClash，再运行增强版目录里的 `FlClash.exe`。保留原安装。两个版本使用同一 Windows 账户的配置和上游数据目录锁，前一个仍在运行时，后启动的版本可能直接退出。
3. 窗口保持宽于 600 个逻辑像素，在左侧点击「线路监控」。默认访问本机 3012 端口。若后台端口已更改，将客户端目录下 `Monitor/port.txt` 改为对应端口号后重开客户端。文件仅接受 1–65535 的整数。请只指向受信任的本机看板。
4. 面板内包含普通监控、链式监控、订阅管理、系统网络、历史记录及配置导出。页面直接使用原后台，操作会真实保存。无需另外导入 v1 脚本。原脚本仍可用于需要额外选择器的配置。

## 顶部工具栏

- 左侧选择策略组，第二栏显示本组当前选择。优先定位「节点选择」或「链式出口」。显示的选择会受到实际分流规则及代理模式影响，不能据此判断每条连接的实际出口。
- 手选组可选成员，再点「切换」。只修改这个组，FlClash 会沿用自己的切换和连接重置设置。Smart、Fallback 等自动组只展示内核报告的当前选择。想固定它们的成员，可在原生「代理」页操作或使用稳线助手。
- 「更新订阅」只刷新 FlClash 当前使用的 URL 配置，沿用原生校验和应用流程。刷新任意供应商订阅前请确认当前配置。要同步最新筛选结果，请先在看板发布 FlClash 配置，并在 FlClash 选中对应的订阅。
- 「刷新面板」重新载入网页。未连接时先检查后台和端口。面板需要微软 Edge WebView2 Runtime。若组件缺失，可从 [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/) 安装 Evergreen Runtime。
- 只允许在面板里打开同一回环地址和端口的网页。外部帮助链接可在浏览器打开。WebView2 的页面脚本无法调用工具栏命令。网页与原浏览器的显示偏好独立。

## 回退和升级

从托盘退出增强版，启动原安装的 FlClash 即可。原版会沿用已经修改的客户端选择和订阅设置，后台历史不会回滚。如果启用了开机启动或 URL 协议关联，回退后请核对所用的程序路径。保留原安装的 Helper 服务，增强版不会另装 Windows 服务。上游客户端的自动更新不包含本扩展，升级时要重新构建和验证。

## 维护

源码保存在 Network Monitor 项目的 `flclash/desktop/`，本地编译产物在 `flclash/dist/Monitor-win-x64/`。在项目根目录用 PowerShell 7 执行。需要 Node.js 24+、Git、Windows .NET Framework 4.8、WebView2 Runtime 和对应的官方 FlClash 0.9.6 Windows x64 安装文件。默认取 Program Files 下的 FlClash，其他路径可用 `-Official` 指定。

```powershell
./flclash/desktop/prepare.ps1
./flclash/desktop/build.ps1
./flclash/desktop/check.ps1 -Smoke
npm test
```

首次准备会在项目的 diagnostics 目录下载 SDK 和依赖。已有完整缓存时可用 `prepare.ps1 -Offline` 离线解析 Dart 依赖。专用检出目录 `diagnostics/flclash-upstream/` 由构建脚本维护，勿在此目录保存私人配置。测试临时关闭上游的两个编译钩子并在结束时还原，请串行运行。冒烟测试短暂显示独立测试窗口，需要本机看板在线。测试使用实际侧栏、页面容器和虚拟切换，不会调用正在使用的代理内核。

| 模块 | 边界 |
| --- | --- |
| integrate.mjs | 给固定版本源码加入页面枚举、七种语言的标题、Windows 侧栏项和对应测试。上游锚点不一致时停止，重复执行不会重复插入 |
| network_monitor.dart | 使用 FlClash 自己的状态与动作，检查当前配置 ID、策略组类型和成员资格。通过匿名管道传递组名、成员名、当前选择及操作回执，不传订阅 URL 和凭据 |
| MonitorHost.cs | 以 WebView2 子窗口嵌入 Flutter 客户区。使用独立的本地 WebView2 数据目录，按父窗口像素尺寸同步布局，退出后清理子进程，不新增 HTTP 监听 |
| build.ps1 | 在原版之外构建 Dart AOT 和面板宿主。固定并验证官方运行器、Rust 库、Concord 与 Flutter 引擎，复用同版原生组件，保留上游资源，无需重编译代理内核 |

### 版本依据

- [FlClash v0.9.6](https://github.com/concord-net/FlClash/tree/dc3f620159197a3bfeb99f6d70185266d314de42) 与 [Prism UI](https://github.com/chen08209/prism_ui/tree/be311026e8951345a39a9152559aa924fd9dc021)，Flutter 3.50.2，Dart 3.14.2。
- [WebView2 SDK 1.0.3650.58](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3650.58)。上游和微软许可文件分别位于客户端根目录及 Monitor 子目录。
- 本地构建供当前部署使用，未将个人数据或原生运行时上传到项目仓库。向他人分发时需按上游许可证提供对应源码与许可文件。
