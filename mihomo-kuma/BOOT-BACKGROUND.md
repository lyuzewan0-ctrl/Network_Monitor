# Windows 后台运行

新安装可以先按照[项目说明](../README.md)在终端启动所需服务。计划任务是可选的完整部署方式，会管理五个服务，适合使用独立 PM2 环境的机器。

## 使用前检查

- 使用专门的运行账户或本项目独立的 PM2_HOME。安装器会停止该 PM2 守护进程及它管理的所有程序，并替换名为 Network Monitor Background 的计划任务。
- 先检查配置、依赖、内核和凭据。用同一账户运行并保存 ecosystem.config.cjs 中的五个服务。提前备份配置、数据库、加密文件和原计划任务。
- 安装前阅读 install-boot-background.ps1。脚本注册 S4U 任务，需要有相应权限，运行时只使用受限权限。脚本会把已存在的旧凭据迁移到 DPAPI LocalMachine 存储，文件访问权限仅授予运行账户和 SYSTEM。

## 启动与维护

boot-launch.ps1 会检查凭据并启动后台监督进程。监督进程定期检查 PM2 和进程身份，异常时尝试恢复。关机、睡眠或休眠时无法采样。

Windows 计划任务默认优先级 7 会让子进程继承低于正常的调度优先级。CPU 繁忙时，物理网卡查询可能超过 12 秒，导致两池报 `PROBE_INTERFACE_UNAVAILABLE`。后台启动程序和两个采集器在启动时会将自身的 BelowNormal 调回 Normal，其他优先级保持不变。若系统拒绝调整，日志会出现 `MONITOR_PRIORITY_UNAVAILABLE`，采集仍要求每轮前后确认物理网卡。已运行的 PM2 守护进程不会被自动调整。

检查 runtime/boot-preflight.json、runtime/background-status.json 和实际采集时间戳确认状态。维护时先暂停计划任务的自动恢复，在原会话中操作，勿从交互会话另启守护进程。维护完成后再恢复任务。不要在生产机器上运行故障模拟脚本。
