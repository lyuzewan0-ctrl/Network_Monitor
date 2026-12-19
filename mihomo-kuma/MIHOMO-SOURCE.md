# Mihomo 与 Clash Verge Rev 的订阅兼容依据

以下行为按官方源码 [Mihomo v1.19.31](https://github.com/MetaCubeX/mihomo/tree/v1.19.31) 和 [Clash Verge Rev v2.6.0](https://github.com/clash-verge-rev/clash-verge-rev/tree/v2.6.0) 核对。客户端版本用于核查导入逻辑，实际安装版本及本地覆写可能不同。

## 完整路径与出口

每个前置与后置组合对应一个独立的后置代理副本，在该副本的 `dialer-proxy` 中写入前置的唯一名称，出口组只引用同一后置的这些副本。切换时只改变抵达后置的路径。实际公网 IP 是否固定还取决于后置服务商的地址分配。后置自身失效时，同组所有路径都可能不可用。

- [代理拨号器](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/adapter/outbound/base.go#L199-L217)在[实际拨号时查找名称](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/component/proxydialer/byname.go)。[组解析器](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/adapter/outboundgroup/parser.go#L48-L221)会记录组级 `dialer-proxy` 的错误，拒绝 `relay` 和未知组类型，包括 `smart`。
- [命令行校验](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/main.go#L151-L190)支持 `-t -f -` 从标准输入读取非空配置。通过解析后还应检查名称唯一、前置引用存在、链路无环，并用真实流量验证双跳。切勿将 `DIRECT` 或其他出口当成同组兜底。
- [选择缓存](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/hub/executor/executor.go#L441-L467)可按组名恢复成员。组名和路径名应独立于分数与排名。若旧成员已移除，请在客户端检查并解除失效的手动固定。

## 客户端内核如何选路

| 类型 | 对长期评分的使用与限制 |
| --- | --- |
| [select](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/adapter/outboundgroup/selector.go#L103-L112) | 手动选择优先。所选成员不存在时使用列表首项，成员故障时不会自动切换。 |
| [fallback](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/adapter/outboundgroup/fallback.go#L105-L151) | 无手动固定时按顺序选择测试 URL 上首个存活的成员。高分靠前，恢复后重新优先。全挂时仍尝试首项。 |
| [url-test](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/adapter/outboundgroup/urltest.go#L102-L146) | 评分用于筛选候选，运行中按实测延迟、手动固定和 `tolerance`（毫秒）选路。 |
| [load-balance](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/adapter/outboundgroup/loadbalance.go#L129-L260) | 评分用于筛选候选。内核支持 `consistent-hashing`、`round-robin` 和 `sticky-sessions`，不按 Smart 权重分流。 |

[定时健康检查](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/adapter/provider/healthcheck.go#L44-L62)按 `interval` 秒执行，`timeout` 单位毫秒，默认 5000。默认 `lazy: true` 会跳过空闲组的周期检查，设为 `false` 会增加后台请求。[探测请求](https://github.com/MetaCubeX/mihomo/blob/v1.19.31/adapter/adapter.go#L166-L278)使用 HEAD，不跟随重定向。选择支持 HEAD 的 HTTPS 测试地址，若限制 `expected-status`，须与该地址实际响应一致。验收看组的 `now`、对应 URL 的健康状态及新连接走向，已建立的 TCP 连接不会迁移。

## 固定订阅与重载

[下载处理](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.6.0/src-tauri/src/config/prfitem.rs#L193-L222)要求成功的 2xx 响应。[正文解析](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.6.0/crates/clash-verge-subscription/src/lib.rs#L29-L80)要求 YAML 包含 `proxies` 或 `proxy-providers`。导入可用 `Content-Disposition` 指定安全文件名，响应头 `profile-update-interval` 单位为小时。客户端已有更新间隔优先，[调度器](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.6.0/crates/clash-verge-profile/src/subscription_schedule.rs#L12-L41)使用分钟，关闭自动更新或间隔为零会停用定时拉取。

原始订阅刷新、配置发布和客户端拉取各有周期。服务器可跳过相同内容的发布。Clash Verge Rev 对[当前订阅的更新](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.6.0/src-tauri/src/feat/subscription.rs#L164-L187)仍可触发配置应用，[客户端防抖](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.6.0/src-tauri/src/core/manager/config.rs#L280-L293)按时间判断。建议根据实际变更频率设置拉取间隔。
