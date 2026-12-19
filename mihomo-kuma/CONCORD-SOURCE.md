# Concord 与 FlClash 的订阅兼容依据

独立校验和探测针对 [Concord v0.1.0+3](https://github.com/concord-net/concord/releases/tag/v0.1.0%2B3)。[FlClash v0.9.6](https://github.com/concord-net/FlClash/tree/v0.9.6) 的 `concord` 子模块锁定在 [1a5fa60](https://github.com/concord-net/concord/tree/1a5fa60285bc2a864a5cd539c55a81f13b31eba0)。[两者相差 7 个提交](https://github.com/concord-net/concord/compare/1a5fa60285bc2a864a5cd539c55a81f13b31eba0...v0.1.0%2B3)，策略组及权重解析相同。独立版多了对反复慢连接的修正，同一配置在两个版本上的实时选择可能不同。

## 固定出口与策略

在每个[后置节点副本](https://github.com/concord-net/concord/blob/62ba5f98e7de41dc517dc0166fa4b15f241a26c4/crates/config/src/proxy/parse.rs#L232)写入指向前置的 `dialer-proxy`。同一后置的组只放这些完整路径，保持组名和成员名唯一且稳定。组级 `dialer-proxy` 会被忽略，`relay` 会被拒绝。后置失效时，换前置也可能无效。公网 IP 是否稳定取决于后置服务商。

[策略组解析](https://github.com/concord-net/concord/blob/62ba5f98e7de41dc517dc0166fa4b15f241a26c4/crates/config/src/group.rs#L199-L296)和[运行时选路](https://github.com/concord-net/concord/blob/62ba5f98e7de41dc517dc0166fa4b15f241a26c4/crates/group/src/group.rs#L550-L609)支持五种策略。手选 `select` 保持显式选择。未固定时，`fallback` 取顺序中首个健康成员，全挂时尝试首项。`url-test` 比较探测延时并考虑容差。`load-balance` 支持 `consistent-hashing`、`round-robin` 和 `sticky-sessions`。只有 `smart` 使用下述权重。

## Smart 如何使用长期评分

- [权重解析](https://github.com/concord-net/concord/blob/62ba5f98e7de41dc517dc0166fa4b15f241a26c4/crates/config/src/group.rs#L123-L185)接受单个字符串，例如 `policy-priority: '^path-a$:1.25;^path-b$:0.85'`。分号分隔条目，最后一个未转义冒号分隔模式和正有限因子。解析器会先去掉一层反斜杠。[匹配器](https://github.com/concord-net/concord/blob/62ba5f98e7de41dc517dc0166fa4b15f241a26c4/crates/group/src/priority.rs#L41-L69)先尝试正则，编译失败时按子串匹配。取首个匹配，默认因子为 1。生成时应匹配稳定标识，避免把订阅中的任意名称直接拼到表达式。
- [运行时评分](https://github.com/concord-net/concord/blob/62ba5f98e7de41dc517dc0166fa4b15f241a26c4/crates/group/src/smart/select.rs#L40-L188)以成功探测延迟中位数为基础，除以因子后加上随时间衰减的失败惩罚，数值低者优先。例如延迟 100 ms、因子 1.25 时基础值为 80 ms。因子越大越受偏好，无法据此推算流量占比。`tolerance` 以毫秒计，原选择在容差内时继续沿用。
- [Smart 运行说明](https://github.com/concord-net/concord/blob/62ba5f98e7de41dc517dc0166fa4b15f241a26c4/docs/usage.md#smart-groups)说明 `now` 表示新站点的首选。TCP 可以按站点记忆上次路径一小时，既有连接不会迁移。手动固定会覆盖自动选择，直到清除或成员被暂时剔除。自动切换验收应清除固定，使用新连接并检查实际双跳。成员变化或网络切换可能清空学习状态。

## 校验和客户端更新

[命令行校验](https://github.com/concord-net/concord/blob/62ba5f98e7de41dc517dc0166fa4b15f241a26c4/bins/desktop/src/check.rs)使用 `-t -c <配置文件>`。必须检查退出码及 JSON 中的 `warnings`。[不受支持的节点可能被跳过](https://github.com/concord-net/concord/blob/62ba5f98e7de41dc517dc0166fa4b15f241a26c4/docs/compatibility.md#deliberate-differences)。本机用合成的两条双跳路径和五种策略组分别验证独立版与 FlClash 0.9.6 自带内核，正常配置均无警告。将一个权重改为 0 后，二者仍返回退出码 0，同时给出 `info / not_applied / policy-priority`。校验时应拒绝被跳过的权重。该检查不证明链路可达，也不会测量公网 IP。

在 FlClash 中通过 URL 添加 Concord 固定订阅，同机可以使用回环地址。[下载](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/common/request.dart#L68-L96)超时 20 秒，上限 [128 MiB](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/common/request.dart#L348)。客户端[先校验临时文件，再覆盖现有配置](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/models/profile.dart#L161-L228)。普通策略组无需开启额外入站信任，注意[订阅安全处理](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/common/task.dart#L163-L211)会限制额外监听、隧道及自定义证书。

URL 订阅默认[每天](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/common/constant.dart#L103-L117)自动刷新，可在[编辑页](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/views/profiles/edit.dart#L113-L126)设置正整数分钟。客户端按本地间隔判断[是否到期](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/providers/actions/resources.dart#L139-L158)，运行期间每轮完成 [20 分钟后](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/application.dart#L119-L127)才再次检查。服务端发布后如需立即生效，请手动刷新。未强制应用时，[最终配置摘要相同可跳过重载](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/providers/actions/setup_apply.dart#L319-L331)。日常路径故障由内核实时处理，无需等待订阅刷新。
