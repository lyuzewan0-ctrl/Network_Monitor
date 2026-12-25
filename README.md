[English](README.en.md) · [安装与升级](docs/INSTALL.zh-CN.md) · [使用说明](使用说明.md) · [翻译贡献与术语表](docs/I18N.zh-CN.md)

**[管理普通池](http://127.0.0.1:3012/?pool=1) · [管理链式池](http://127.0.0.1:3012/chain?pool=1)**　从订阅库存勾选成员，预览后加入监控。默认混合管理，可固定任意数量的在监成员，剩余名额自动探索。[批量操作、暂停与撤销](使用说明.md#管理监控池)

右上角语言菜单提供自动、简体中文和 English。界面和翻译资源都由本机服务提供。切换不会修改节点名、订阅、规则标签或采集任务。升级已有安装时请同时更新根目录依赖。

![Network Monitor 普通监控看板（示例数据），展示七个节点最近 24 小时的风险分、失败率和延迟](docs/dashboard.png)

<p align="center">
  <strong>哪条线路更稳？哪些节点经常超时？</strong><br>
  Network Monitor 在本机持续检测代理节点，让你对比最近 6 小时、24 小时或 1 周的表现。<br>
  <a href="#快速开始">快速开始</a> · <a href="http://127.0.0.1:3012/">打开本机看板</a> · <a href="mihomo-kuma/BOOT-BACKGROUND.md">开机自启</a> · <a href="AI_GUIDE.md">AI 配置指南</a>
</p>

**[发布订阅](http://127.0.0.1:3012/chain-export)**　监控有达标节点后，选择客户端，点击「发布订阅」。新建订阅默认每 60 分钟更新。已有链接和设置在「我的订阅」中管理。[操作说明](docs/multi-client-export.md)

**链式导出**　[兼容性表与手机教程](docs/multi-client-export.md#链式客户端兼容性)列出 12 个完整配置目标和 2 个不支持的目标。新增 10 个目标需单独确认。Shadowrocket 的原生配置以拒绝为首选，待真机核对「代理通过」。[实测范围与复跑方法](docs/chain-lab.md)

**怎么看榜？**　上图是示例数据。大阪节点的延迟比西雅图低，但失败率更高。想要稳定，先在「正式榜」里挑风险分低的节点，再比较延迟。新节点会先进入「观察榜」。

> [!TIP]
> **想让 AI 帮你安装？** 可以直接对它说「请阅读 [AI_GUIDE.md](AI_GUIDE.md)，帮我在 Windows 上启动普通监控。」订阅链接和密码只在本机填写。

在[普通监控](http://127.0.0.1:3012/)和[链式监控](http://127.0.0.1:3012/chain)中可比较风险分、延迟、下载均速及波动。**监控池定时自动测速默认开启**，每 15 分钟最多测 3 项，每项最多 4 MiB，共享滚动 24 小时预算 1,152 MiB。全局默认交叉使用 Cloudflare 与 OVH。支持按来源单独选站，链式按最终出口选择。策略变更后，受影响的测速指标重新积累，旧记录仍可查阅。在「监控设置 → 下载测速」可关闭或调整。点击名称查看出口 IP、速度趋势和晚高峰表现。[历史记录](http://127.0.0.1:3012/history)保留执行结果和旧版本数据。详见[任务设置与测速说明](mihomo-kuma/QUALITY.md)。

新安装默认开启出口核验。普通节点和链式组合通过已核对的目标路径向 [ipify](https://www.ipify.org/) 查询出口 IP，再使用本地 DB-IP 免费数据库显示国家或地区、州省和城市，无需注册或配置 Token。数据不全时仅显示可用层级，地点为估计值。普通核验开关在「监控设置 → 地区与出口核验」，升级保留已保存的开关。

**出口 IP 信誉默认关闭。** 如已获 IPPure 授权，可在「监控设置 → 出口 IP 信誉」开启。普通和链式监控共享结果，IP 风控分越低越好，不参与线路评分或轮换。[查询方式与隐私说明](mihomo-kuma/REPUTATION.md)

[IP Geolocation by DB-IP](https://db-ip.com/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [数据说明](THIRD_PARTY_NOTICES.md)

**[规则方案与下载质量轮换](mihomo-kuma/RULES.md)**　在「监控设置 → 高级规则」中按需编辑评分、条件和智能标签，或直接打开[模拟与回放](http://127.0.0.1:3012/rules)。常规轮换默认轮出风险末位 3%，普通池按池容量计算，链式按每个后置组的容量分别计算并在组内排名，四舍五入且至少 1 条。两池下载质量轮换默认自动执行，每 4 天按近 7 天下载质量分轮出末位 5%，至少 5 次有效测速才参评。自动下载测速和自动质量轮换是独立开关。

## 快速开始

准备一台 **Windows x64** 电脑，安装 [Node.js 24 或更高版本](https://nodejs.org/zh-cn/download)。无需启动 Clash 客户端，也无需安装 Uptime Kuma。

**1 · 下载并解压**　解压[项目源码](https://github.com/lyuzewan0-ctrl/Network_Monitor/archive/refs/heads/main.zip)，在项目里新建 `mihomo-kuma/runtime/kernel/`。下载 [Concord v0.1.0+3（Windows x64 独立版）](https://github.com/concord-net/concord/releases/download/v0.1.0%2B3/concord-v0.1.0.3-x86_64-pc-windows-msvc.exe)，保留原文件名放入该目录。

普通和链式监控默认使用 **Concord**。要使用 Mihomo，可按[内核校验表](AI_GUIDE.md#内核校验表)安装对应版本，在本机配置中设置 `probeNetwork.kernel` 为 `mihomo`。已有安装请先核对[升级说明](mihomo-kuma/DUAL-PUBLICATION.md#已有安装升级)。

**2 · 安装并检查**　在项目根目录（含 `package.json`）打开 PowerShell，运行以下两条命令。

```powershell
npm ci --ignore-scripts
npm run doctor -- --require=subscriptions,collectors
```

只用普通监控时，确认「Web 看板」「订阅库」「普通与链式采集」三项通过即可。[自检帮助](PLATFORM.md)

**3 · 启动监控**　在项目根目录打开三个终端，按顺序各运行一条命令，保持窗口开启。

| 第一个 · 订阅服务 | 第二个 · 节点检测 | 第三个 · 看板 |
| :---: | :---: | :---: |
| `npm run subscriptions` | `npm run ordinary` | `npm run web` |

**4 · 添加订阅**　打开[订阅管理](http://127.0.0.1:3012/subscriptions)，选择一个「普通 / 前置」来源，填入本机可直接访问的 HTTPS 订阅链接，勾选「启用来源」并保存。显示「已验证」后，到[普通监控](http://127.0.0.1:3012/)查看首批结果。

## 还能做什么？

| 我想… | 从这里开始 |
| --- | --- |
| 调整普通监控容量或启用自适应并发 | 在「监控设置 → 轮换与容量」调整[容量与并发](mihomo-kuma/POOL-CAPACITY.md)。容量可设为 5–120 个节点，默认固定 8 并发 |
| 找出更稳的双跳线路 | [添加后置订阅](mihomo-kuma/SUBSCRIPTIONS.md)，另开终端运行 `npm run chain`，查看[链式监控](http://127.0.0.1:3012/chain) |
| 调整链式监控容量或启用自适应并发 | 在链式监控设置中调整[容量与并发](mihomo-kuma/POOL-CAPACITY.md#链式探测并发)。默认[独立探索](使用说明.md#独立探索如何选前置和后置)，在表格按后置分配 2–120 条组合总预算。均衡探索仍可选 2–24 个前置搭配 5 个后置。默认按在监组合数分配 6、8 或 12 并发 |
| 给手机、路由器和桌面客户端分别生成订阅 | [多客户端使用说明和兼容性矩阵](docs/multi-client-export.md) · [链式实测与隔离实验室](docs/chain-lab.md) |
| 在 Clash Verge 或 FlClash 使用选好的线路 | 导出[普通代理](使用说明.md#普通代理导出)或[链式代理](使用说明.md#按后置导出)，按客户端分别[预览和发布](mihomo-kuma/DUAL-PUBLICATION.md) |
| 在 FlClash 里切换自动策略和手选线路 | 安装 [FlClash 稳线助手](flclash/README.md)，链式组只在同一后置内切换前置 |
| 确认常用网站能否正常访问 | 按[安装说明](PLATFORM.md)启用[系统网络监控](proxy-sync/README.md)，查看最近 15 天的记录 |
