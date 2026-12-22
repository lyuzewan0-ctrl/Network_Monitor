# 规则 API v3

## 权限和并发

在本机看板的 `/api/rules` 操作。沿用看板回环地址、Host 和同源检查。写请求使用 POST、`Content-Type: application/json` 和 `X-Rotation-Control: 1`。请求体上限 131072 字节，方案集上限 120000 字节。此接口信任本机进程，请勿反向代理到公网。不要向外分享含私人标签、成员标识或 IP 的方案。服务只解析受限数值公式。

GET 返回 `{schema,book,history,basic}`。使用当前 `schema` 的字段、动作、默认值、触发列表和约束构造草稿。GET 加 `?history=ordinary` 或 `?history=chain` 读取该池最近评价。前者返回的 history 是版本历史，两者含义不同。

| POST action | 字段 | 结果 |
| --- | --- | --- |
| validate | book | 校验并返回兼容转换后的草稿，不写库 |
| simulate | book、pool，可选 indices、compare、at | 评价当前草稿。indices 为当前方案内从 0 起的下标数组，附带标签、保护和禁止规则。compare 为另一方案 ID，at 为历史评价毫秒时间戳 |
| save | revision、book | 原子保存全部方案。book.active 指向拟使用的方案。生效方案含自动动作时传 confirmAuto 为 true |
| rollback | revision、to、按需 confirmAuto | 从保留版本恢复，生成新版本 |
| reset | revision、confirmAuto 为 true | 重建默认方案，两池下载质量轮换自动执行，保留运行状态 |
| execute | revision、id、pool、confirmAuto 为 true | 仅限当前生效的手动触发自动规则。返回 202 表示排队。下次符合安全条件的自然采集边界处理，一小时后失效。每池保留最近请求，60 秒内重复请求拒绝。重新保存方案会清除请求 |

保存使用 GET 获得的顶层 `book.revision` 作为请求中的 revision。409 表示版本冲突或手动请求过密，先读回核对。400 包括校验、公式、历史过期和缺少自动执行确认。403 表示来源或请求头不符，413 表示请求太大，503 表示当前无法提供数据。规则保存不触发订阅发布。方案版本保留 20 份，两池各留最近 12 次评价。

## 下载质量轮换

GET `?forecast=ordinary` 或 `?forecast=chain` 只读估算已保存方案。返回 mode、next、due、capacity、count、settings、rows 及暂缓原因。rows 为建议轮出的成员和预计替补。当前没有名单时返回 null。模拟有独立任务时，内置质量建议另列在 quality 中。

每个方案的 normalPercent 和 chainNormalPercent 分别设置普通池和链式分组常规轮出比例。范围 0.1–100，步长 0.1，默认均为 3。旧方案缺少这两个字段时读取默认值。batch 只限制普通池独立自定义轮换。模拟结果的 normal 包含 percent、quota、out 和 into，链式分组的 normal.groups 逐组返回 key、name、capacity、percent、quota、used、remaining 和 next。各组的容量、名额及期限分别计算。顶层 quota、used 和 remaining 仅为逐组求和，不用于跨组分配。均衡矩阵保持整轴交换。

每个方案的 ordinary 与 chain 独立保存相同结构。percent 的 5 表示 5%，按容量四舍五入且至少 1 条，与自定义动作的百分比取法不同。公式变量见 schema.qualityNames，结果越高越好。

~~~json
{"mode":"auto","interval":4,"window":7,"percent":5,"samples":5,"formula":"(0.6 * mean + 0.4 * p20) / (1 + downsideCV)"}
~~~

旧方案可能带有 ruleMetrics，保留原有自定义规则的版本范围与低速占比计算口径，不影响内置末位排序。质量分、P20 和下行波动率的 API 字段为 downloadScore、p20、downsideCV。历史旧版 score 为原质量优先级，依据 basis.ranking 区分新记录。

## 可执行的只读示例

在 Node.js 24 或更新版本运行下列模块。它添加一条仅模拟规则到内存副本，不保存。使用系统默认看板端口。

```js
const url = 'http://127.0.0.1:3012/api/rules'
const {book, schema} = await (await fetch(url)).json()
const plan = book.plans.find(p => p.id === book.active)
plan.rules.push({
  id: crypto.randomUUID(), name: '低质量轮出', scope: 'ordinary',
  enabled: true, action: 'rotate', tag: '',
  when: {join: 'all', items: [
    {field: 'tests', op: 'ge', value: 10},
    {field: 'successRate', op: 'lt', value: 0.5}
  ]},
  run: {...schema.options, mode: 'preview', trigger: 'interval',
    every: 72, hours: 168, sort: 'successRate', direction: 'asc',
    take: 3, limit: 2, cooldown: 24}
})
const response = await fetch(url, {
  method: 'POST',
  headers: {'Content-Type': 'application/json', 'X-Rotation-Control': '1'},
  body: JSON.stringify({action: 'simulate', pool: 'ordinary', book})
})
const result = await response.json()
if (!response.ok) throw Error(result.error)
console.log(result.matches, result.selected.length)
```

## 方案格式

导出文件为 `{version:3,book}`。编辑器同时接受版本 1、2 和旧版裸 book。book 包含 active、revision、plans。旧阈值配置按[迁移规则](RULES.md#下载质量判定)转为末位排名。新增带 id、run 的规则使用同一个编译器。设置请从 `schema.options` 复制完整结构，未知属性拒绝保存。每套最多 48 条规则、12 项命名评分、16 个共享参数。每条最多 64 个条件节点，最多 5 层。每套最多 4 种独立连接窗口、8 种独立测速窗口。

- `scope` 取 ordinary、chain 或 all。enabled 为 false 或 mode 为 off 均停用。preview 仅模拟，auto 允许相应动作。动态动作在数据更新、准入、轮换、导出或自动优选环节读取，不另设定时器。
- `trigger` 按 `schema.timing[action]` 选择，未列出的动作取 before。rotate 和 record 支持 monitor、speed、interval、daily、weekly、manual。每池在自然采集边界消费事件。间隔 every 为小时，time 用本机 HH:mm，weekday 取 0 到 6，0 为星期日。首次间隔从建立进度开始，日历取下一个指定时刻，错过多次只评价一次。监测触发不保证每分钟都能交换，原有轮换、复核、停机等均可推迟评价。
- `hours` 为 0 时连接跟随当前分析窗口，下载跟随该池质量窗口，1–336 指定独立小时数。连接证据受实际入场、连续观察、版本和留存限制。时钟按方案和规则 ID 隔离，复制需生成新 ID。修改同 ID 的周期按既有进度重新计算。实际交换才登记冷却。自定义冷却以小时为单位。内置下载质量轮换不产生冷却。
- `when` 使用 `{join:'all'|'any',items:[…]}` 或 `{field,op,value}`，两者均可加 not。数值比较 gt、ge、lt、le、eq、ne，文本 eq、ne、contains，标签 has、lacks。in 接受 1–32 项数组，between 为两端包含的数值区间。missing、present 的 value 为 null。未知值的比较及其取反都不命中。比例按 0–1 输入。
- `scores` 是可选数组。每项含 name（如 s_speed）、label、formula。可用连接和测速数值及共享参数，不引用其他自定义分，防止循环。示例为 `effectiveAvg / (1 + riskScore / 100)`。effectiveAvg 已计入有效失败，不必再次乘以成功率。评分缺失时不排序。
- `sort` 为空时保留输入顺序，轮换必须选数值指标。percentile 是当前池或候选集中严格更小的有效值数除以有效数减一，唯一有效值取 0.5。deltaMean、deltaMedian 为与同组均值和中位数的差。先过滤再按 asc 或 desc 排序，同分按稳定标识，缺值跳过。take 为选取数，percent 为 true 时按匹配数量的百分比向上取整。limit 为动作上限，0 表示不限，轮换必须填 1–30。priority 范围 0–999，大值优先，同级按列表顺序。保护、禁止优先于偏好。多来源同名标签取并集，所有来源均失效后自动消失。
- 模拟在内存里把未停用的预览规则视作生效，按同时触发估算。实际执行只处理对应时机到期的规则。trace 含逐条判断、指标、名次及受限原因。历史仅冻结当时的聚合数据，partial 标志表示不能还原全部窗口、队列与验证。导出及自动优选只显示规则影响，最终选择还需客户端能力、路径及固定名额检查。

## 维护与恢复

`rule-model.mjs` 验证并编译，`rule-facts.mjs` 按窗口读取本地事实，`rule-batch.mjs` 统一评分、标签、排序和冲突，`rule-schedule.mjs` 检查进度。普通库 meta 的 ruleBook、ruleVersions、ruleRequests 由 Web 管理。两池原轮换状态中的 quality.ticks 持久化各自进度，最多保留 576 项。使用旧代码前先导出新方案并恢复可被旧版解析的版本，处理完待复核任务，再按 [维护流程](RULES.md) 同步恢复四项服务。保留新采集数据，不用旧数据库覆盖在线历史。
