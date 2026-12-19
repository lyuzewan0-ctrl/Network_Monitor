# 系统网络监控（原 proxy-sync）

独立读取 Windows 系统代理设置并检测 HTTP/HTTPS 目标，不连接 Uptime Kuma，也不修改其他软件的代理配置。

配置文件是 `monitor.config.json`；示例见 `monitor.config.example.json`。运行 `node proxy-sync.mjs`，页面位于主项目 `/connectivity`。

## 配置

- `targets`：目标列表，每项含稳定的正整数 `id`、`name`、`url`。
- `intervalMs`、`retryIntervalMs`：正常检测和失败重试的间隔。
- `timeoutMs`：单次检测总超时，包含代理连接、TLS 与重定向。
- `maxRetries`：首次失败后允许的重试次数；超出后才判定为宕机。
- `maxRedirects`：最大重定向次数；禁止 HTTPS 降级到 HTTP。
- `acceptedStatus`：如 `["200-299"]`。
- `pollIntervalMs`：调度检查间隔，默认 5000 毫秒；代理变化在下一次计划检测时生效，不插入额外探测。
- `protocol`：无协议前缀的系统代理地址采用的协议，默认 HTTP；支持 HTTP/HTTPS/SOCKS。

系统代理关闭时直连；开启时使用目标协议对应的代理地址。读取失败、无法解析的代理或 PAC 配置显示为“检测不可用”，不会默默改成直连并报告成功。手动 HTTP 请求代理不能绕过操作系统的 TUN/VPN 路由。TLS 证书始终校验。

## 通知

沿用已安装的 NotificationForAll `notify-all.ps1`，支持桌面和既有手机通知配置。仅 `notifications.monitorIds` 中明确列出的目标可通知；`enabled=false` 或 `monitorStatus=false` 可关闭。默认示例关闭通知。

当前部署保留原 Google 目标 ID 1 的许可范围，普通/链式节点不会自动获得通知权限。首次检测建立基线；仅稳定状态发生正常↔宕机变化时通知，重试中和未知状态不通知。基线持久化，重启不会重复发出相同状态通知。更换目标配置会重新建立基线。

检测记录与状态先提交，再调用通知程序；通知失败不会改写检测结果。通知通道不可用会写入事件日志，但不会补发历史通知。监控自身完全停止时需外部系统负责失联告警。

## 数据与调试

`runtime/connectivity.sqlite` 保存 15 天原始记录与当前状态，`runtime/status.json` 供页面读取。两者均不上传。

```powershell
npm ci --ignore-scripts
npm test
node proxy-sync.mjs --once --no-notify
```

单次调试也遵守数据库中既有的下一次检测时间；互斥锁防止与后台实例同时运行。不要用生产配置运行多个副本。
