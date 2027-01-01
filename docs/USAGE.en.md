# Using Network Monitor

[简体中文](../使用说明.md) · [Install](INSTALL.en.md) · [Glossary](I18N.en.md)

## Desktop control center

After [installation](INSTALL.en.md), use the left navigation pane to switch views. At narrow widths, hover over icons for labels or expand the menu at the top left. The bottom gear opens Control center. Select system, light or dark appearance, language and sign-in behavior under Personalization and startup. Scroll down for services, recovery and update checks. Choose Add subscription, open a front source's settings, enter an HTTPS URL, enable and save. Add a back source before enabling chains. Close to the tray, double-click to restore, or right-click to quit while monitoring continues. The browser dashboard stays available.

Diagnose checks WebView2 and local endpoints. Managed installations also check Node, SQLite, interfaces, credential protection and Concord. For DOWNLOAD check GitHub access and proxy settings. For PORT check conflicts. For KERNEL check the pinned binary. Then choose Start & check or Restart & repair. For an external installation, restore the original services and reconnect. Stopping managed services also pauses publication.

## Monitored time

Single-hop and chain rankings automatically accumulate 6 hours, 24 hours or one week of monitoring. With eight hours of use per day, the 24-hour window usually fills on day three. Expand **Monitored time** in a node or pair’s details to compare elapsed time and wall-clock coverage. Results from evening sessions describe evening performance.

Windows power transitions and confirmed loss of all physical default routes pause the clock. On return, recent good performers get priority within the usual probe budget. Real node failures count. Collector faults and unexplained gaps still reduce coverage. Earlier gaps are not reconstructed on upgrade.

The three windows look back at most 3, 14 and 45 days respectively. Ranking still requires 30 samples and 90% of both the target span and expected samples. Changing the display window leaves rotation settings intact. Subscription refreshes, proof expiry, cooldowns, speed budgets, peak hours and calendar-day trends use real time.

## Manage a pool

Choose **Manage pool** on the [single-hop](http://127.0.0.1:3012/?pool=1) or [chain](http://127.0.0.1:3012/chain?pool=1) page. You can also select active rows or queued nodes on the dashboard first. The full FlClash Monitor 3.2 client opens the same dialog from the page title menu.

Dashboard selections open in a focused view. Use **Show all** to see the rest. Each exit keeps its own selection. Batch actions affect only checked matches in the visible group.

- Each row shows uptime, successful P95 latency and average download speed. Select the metrics for risk, streaks, coverage, observation progress and test quality. An asterisk indicates few speed samples. A dash means a measurement is unavailable. Missing checks, collection errors and service stops do not count as recent outages.
- Current and observing scores come from the dashboard. Past results cover retained checks of inactive identities within the chosen window and can span admissions. Previous single-hop rotation summaries are separate. Draft moves preserve these labels. Chains use the selected entry–exit pair. Expand the entry reference for the separate single-hop report.
- **Filters** combines presets, conditions and sorting, with missing values last. Choose 6 hours, 24 hours or a week and a separate 1, 7, 30, 90 or 365-day speed window. Excellent uses your browser’s excellence criteria and their required speed window. Poor means below those criteria with over 10% failures. Both require ranking eligibility. High P95 exceeds 200 ms. Slow means an effective average under 30 Mbps with at least two valid tests.
- Select the timestamp to refresh. Idle views refresh about once a minute. Selecting members or opening details pauses automatic reordering. Filtering and sorting never start probes, change the queue or modify publication rules.

1. Active members are on the left. The right pane shows subscription inventory, the queue or inactive members. Search and filter, then use the center arrows or drag between panes. Select all includes matches beyond the visible rows.
2. New members start selected and unpinned. Click ☆ to pin or ★ to unpin a member. For a mixed selection, **Pin all** and **Unpin all** affect only selected active members matching the current filters in this group. **More options → Pin new members automatically** takes effect immediately for future additions and copies. The browser remembers this choice separately for each pool.
3. In chains, the star beside the exit selector protects the group while allowing unpinned entries to rotate. Pinning a pair also protects its group. Switch exits without losing your draft. **More options** lets you follow a client or copy entries to another group while preserving existing pins and holds.
4. Removing members reduces the roster. Use **Actions** to pause, exclude or restore selected rows. Review the counts and impact. Undo or Ctrl+Z steps back. Cancel discards the draft. Save applies all groups together. **Activity** keeps 50 recent operations and supports successive undo while the roster and versions are compatible.

Select the mode name to change it. **Mixed** is the default. Pin 45 out of 60 to leave 15 slots for exploration, or pin them all. **Automatic** releases pins, including exit groups. Pauses and exclusions survive. Adding unpinned members keeps Automatic mode. Pinning a member or exit switches to Mixed. **Manual** stops automatic admissions, reductions and rotation while scoring, exit verification and quality checks continue.

Removal prevents automatic return for 24 hours. Automatic rotation and subscription changes preserve the exploration size. A timed pause reserves a slot and keeps its pin until the first successful sync after expiry. Exclusion lasts until restored to inventory. If an enabled source drops a pinned or manually managed member, its identity retains a slot until it returns or you release it from **Inactive**.

Direct admissions bypass the queue, region quotas and cooldowns, starting a fresh observation period under the usual scoring thresholds. Existing chain pairs survive removal of their single-hop entry. A manually chosen pair can start observation before its entry qualifies. Editing individual pairs converts balanced or weighted allocations to exit groups after preview. Automatic filling still rechecks at most one qualified entry per round.

Changes preserve historical samples and existing published files. Future publications recheck qualification. Export pins cannot override a pause, exclusion or removal hold. Use the separate sample exclusion page to omit a time range from evaluation.

Adaptive collection is on by default. Explicit opt-outs survive upgrades. The collectors share per-entry leases with speed tests. The traffic allowance, quality thresholds, history and publication checks remain separate. Only confirmed samples can offset time lost to long collection rounds. Ranking still requires 30 valid observations, 90% time span and 90% effective coverage.

Large pools and high concurrency can increase system load and collection time. The offline benchmark in `lab/pool-stress.mjs` exercised 10,000 simulated members per pool for one round with in-memory storage. Real network throughput and long-term storage at that size are unverified.

## Language and privacy

Choose **Auto**, **English** or **简体中文** in the upper right. Auto follows your browser preferences. Unsupported languages fall back to English. The choice persists for this browser and origin. Switching reloads the page. Save any edits first. A tab with edits defers a change made in another tab until you reload it. With storage disabled a manual override lasts for the current load. Node names, custom tags, profile names, raw diagnostic records and exported policy identifiers retain their original text.

The desktop notifier follows the service account's system locale. Set `notifications.language` to `en` or `zh-CN` in the existing network monitor configuration and restart that collector to override it. Notification permissions and the monitor allowlist remain independent. FlClash uses its own language preference. Its read-only preview accepts `--en` and `--zh-CN`.

## Daily monitoring

1. In **Subscriptions**, add an entry source or an exit source and verify the last successful update. Compare sources using the same filters, window and coverage. Keep credentials in local configuration only.
2. In **Single-hop monitoring**, select the observation window. Filter by region, status, protocol or performance. Review risk score alongside failure rate, sample count and latency. Click a name for evidence and charts. Missing measurements are unknown. A valid failed speed test can contribute zero throughput.
3. In **Chain monitoring**, inspect a pair by exit. A pinned exit node can use more than one IP. Require verified paths when the IP must remain stable. Routine rotation counts unpinned members only. Fully pinned groups have zero rotation slots.
4. Use **History** to inspect previous versions, failed checks and speed trends. In **System network**, inspect direct and system proxy checks separately. An unavailable collector does not imply that a target is offline.
5. In **Monitor settings**, review budgets, test sites, verification, rotation and exclusions. Changing the UI language keeps the existing time zone and window. Exclusion timestamps use Beijing time (UTC+8). Review the impact before confirming an exclusion.
6. Under **Advanced rules**, duplicate a rule set, adjust thresholds or formulas, and simulate it. Compare results with the current set. Replay a past review to inspect its recorded evidence. Saving, activation and execution are separate actions. Review automated actions before enabling them.

## Publishing and recovery

Choose **Publish subscription**, a client and a single-hop or chain profile. Select a template and review filters, groups, DNS behavior, routing and fallback policies. Inspect skipped nodes and compatibility warnings. Verify experimental profiles in isolation, including behavior when both hops fail. Confirm only after reviewing the preview. The download URL and QR code grant access to the profile. Keep both private.

Use the subscription list to view configuration, copy the URL, manage scheduled updates or roll back when a previous version is available. Resetting a link invalidates the old one. A failed update can leave the last good version in service. Verify the timestamp and client connection after a change.
