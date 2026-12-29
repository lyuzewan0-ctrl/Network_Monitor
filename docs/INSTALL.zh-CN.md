# Windows x64 安装与升级

[English](INSTALL.en.md) · [使用说明](../使用说明.md)

## Windows 便携版

在 [GitHub Releases](https://github.com/lyuzewan0-ctrl/Network_Monitor/releases/latest) 下载以 `win-x64.zip` 结尾的附件和 `SHA256SUMS.txt`。用 PowerShell 的 `Get-FileHash` 核对 ZIP 后解压到个人文件夹，双击 `Network Monitor.exe`。启动器未签名。首次需联网下载并校验 Concord。订阅管理、链式监控、暂停和登录启动都在托盘菜单里。[首次运行、端口冲突与保留数据升级](../portable/START.txt)

## 从源码安装

1. 安装 [Node.js 24 或更高版本](https://nodejs.org/zh-cn/download)，解压[源码](https://github.com/lyuzewan0-ctrl/Network_Monitor/archive/refs/heads/main.zip)，在含 package.json 的目录打开 PowerShell。
2. 新建 `mihomo-kuma/runtime/kernel`，放入[指定的 Concord x64 独立版](https://github.com/concord-net/concord/releases/download/v0.1.0%2B3/concord-v0.1.0.3-x86_64-pc-windows-msvc.exe)，保留文件名，按[内核校验表](../AI_GUIDE.md#内核校验表)核对。也可按表准备 Mihomo 并将本机 `probeNetwork.kernel` 设为 `mihomo`。
3. 依次运行 `npm ci --ignore-scripts`、`npm run doctor -- --require=subscriptions,collectors`，核对看板、订阅库和采集器。使用系统网络时另运行 `npm ci --prefix proxy-sync --ignore-scripts`。
4. 在独立终端按顺序运行 `npm run subscriptions`、`npm run ordinary`、`npm run web`。在[订阅管理](http://127.0.0.1:3012/subscriptions)添加 HTTPS 来源。配置后置后运行 `npm run chain`，选装系统网络运行 `npm run connectivity`。后台运行见[开机自启](../mihomo-kuma/BOOT-BACKGROUND.md)。
5. 核对最新采样和时间窗口。若出现语言键，检查根目录依赖并重启 Web 服务。控制面板仅供本机使用。

## 保留数据升级

用原 Windows 账户将代码、依赖锁、配置、DPAPI 文件、生成的订阅与自启配置备份至私有目录。运行中的 SQLite 请使用在线备份并逐库执行 `PRAGMA quick_check`。在独立目录安装依赖并核对本地差异，待采集、测速与发布空闲后通过原进程管理器停相应服务、替换代码并按原顺序启动。禁止两个调度器同时使用同一数据库。

检查健康状态、下一轮采集、发布链接及设置。回滚时先停相应服务，恢复旧代码和依赖，保留最新数据再启动。只有数据损坏并完成额外核对后才单独恢复数据库。

## 可选 FlClash 增强版

准备匹配的官方 v0.9.6，在项目根目录依次执行 `./flclash/native/prepare.ps1`、`./flclash/native/check.ps1`、`./flclash/native/build.ps1 -Preview`。确认后台在线，再执行 `./flclash/native/smoke.ps1 -Language zh-CN`。带系统网络功能的构建、自测和打包都需加 `-WithConnectivity`。正式版使用同目录的 build.ps1 和 package.ps1。新旧版本分目录保存。只读预览可与官方版同时运行，正式客户端共用实际配置，启动前先退出其他正式客户端。详见[原生构建](../flclash/native/README.md)。
