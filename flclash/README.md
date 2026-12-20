# Network Monitor · FlClash 稳线助手

在 FlClash 里直接切换自动策略或手选线路，无需重新生成订阅。适用于 Network Monitor 导出的 **普通优选组** 和 **按后置优选** 的链式组。按 FlClash 0.9.6 的[扩展脚本接口](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/common/javascript.dart)开发。

## 安装 v1.0.0

1. 在 Network Monitor 的[配置导出](http://127.0.0.1:3012/chain-export?target=concord)中选择 FlClash。发布普通代理或按后置优选的链式代理，将对应的**私有订阅地址**添加到 FlClash。已有这类配置可以跳过此步。
2. 打开 FlClash「配置」，在目标配置菜单中选择「扩展 → 前往配置脚本 → ＋ → 通过URL导入」，粘贴下方**公开脚本地址**。也可以下载 [network-monitor.js](https://raw.githubusercontent.com/lyuzewan0-ctrl/Network_Monitor/flclash-v1.0.0/flclash/network-monitor.js)，选「通过文件导入」。
3. 返回「扩展」，在「扩展脚本」中选中 `network-monitor`，点击「立即应用」。每份配置单独绑定，已有脚本的配置请先记下原选项。

```text
https://raw.githubusercontent.com/lyuzewan0-ctrl/Network_Monitor/flclash-v1.0.0/flclash/network-monitor.js
```

## 如何选线

普通代理在「节点选择」选择「全局优选」或地区优选组。链式代理在「链式出口」选定一个后置。打开刚选的组，首项为原策略，后面是备选策略和该组的具体线路。

| 选择 | 适用情形 |
| --- | --- |
| 原策略 · Smart 等 | 默认沿用发布的策略、顺序和权重。曾手选过的组可能记住上次选择 |
| 按序容灾 | 按订阅顺序优先使用健康线路。原策略为 Smart、URL-Test 或负载均衡时提供 |
| 低延迟 | 原策略为 Fallback 时提供，按实时探测延迟选择，切换容差为 50 ms |
| 具体节点或「前置 → 后置」 | 手动固定该线路，失效时需改选。恢复自动选择请点回第一项 |

例如同一个后置有 A、B 两条前置，选择「按序容灾」后，A 探测失败且 B 健康时，新连接可以经 B 到达该后置。不会补入其他后置、单独前置或直连。已有连接不会迁移，后置服务商仍可能改变出口 IP。

## 边界与撤销

- 脚本仅处理加载时的配置对象，无需访问控制器、账号或监控数据库。沿用服务器已发布的顺序和权重，订阅重新拉取后才会拿到新的监控结果。
- 新增策略沿用原健康检查地址、间隔、超时和预期状态，启用延迟探测（`lazy: true`），可能增加探测流量。只想保留原策略和手选时，将脚本开头的 `addAlternative` 改为 `false` 再应用。
- 原自动组会改名为「原策略 · …」，原组名保留给选择器。首次启用后请检查选中项，原自动组的历史或手选状态可能重置。分流规则、DNS、节点、主选择组及业务组保持原样。
- 没看到新选项时，确认当前配置已绑定脚本，优选组至少含两条线路且使用自动策略。纯手选、单成员、自由搭配、固定组合以及结构不匹配的配置不会新增选项。脚本依靠组名、顺序和成员结构识别导出，请只绑定到本项目的配置。
- 在「扩展脚本」改选「无」或原脚本，再点「立即应用」即可撤销。上方链接固定为 v1.0.0，升级可从[版本页](https://github.com/lyuzewan0-ctrl/Network_Monitor/releases)导入新版本后重新绑定。

## 开发验证

在项目根目录安装依赖后执行 `node --test mihomo-kuma/test/flclash.test.mjs`。测试使用项目导出器生成合成配置。缺少[指定版本的 Concord](../AI_GUIDE.md#内核校验表)时会跳过内核校验和回环双跳故障切换测试。
