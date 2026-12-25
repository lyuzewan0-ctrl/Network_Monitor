# Using Network Monitor

[简体中文](../使用说明.md) · [Install](INSTALL.en.md) · [Glossary](I18N.en.md)

## Language and privacy

Choose **Auto**, **English** or **简体中文** in the upper right. Auto follows your browser preferences. Unsupported languages fall back to English. The choice persists for this browser and origin. Switching reloads the page. Save any edits first. A tab with edits defers a change made in another tab until you reload it. With storage disabled a manual override lasts for the current load. Node names, custom tags, profile names, raw diagnostic records and exported policy identifiers retain their original text.

The desktop notifier follows the service account's system locale. Set `notifications.language` to `en` or `zh-CN` in the existing network monitor configuration and restart that collector to override it. Notification permissions and the monitor allowlist remain independent. FlClash uses its own language preference. Its read-only preview accepts `--en` and `--zh-CN`.

## Daily monitoring

1. In **Subscriptions**, add an entry source or an exit source and verify the last successful update. Compare sources using the same filters, window and coverage. Keep credentials in local configuration only.
2. In **Single-hop monitoring**, select the observation window. Filter by region, status, protocol or performance. Review risk score alongside failure rate, sample count and latency. Click a name for evidence and charts. Missing measurements are unknown. A valid failed speed test can contribute zero throughput.
3. In **Chain monitoring**, inspect a pair by exit. A pinned exit node can use more than one IP. Require verified paths when the IP must remain stable. Check the rotation plan and admission constraints before changing capacity.
4. Use **History** to inspect previous versions, failed checks and speed trends. In **System network**, inspect direct and system proxy checks separately. An unavailable collector does not imply that a target is offline.
5. In **Monitor settings**, review budgets, test sites, verification, rotation and exclusions. Changing the UI language keeps the existing time zone and window. Exclusion timestamps use Beijing time (UTC+8). Review the impact before confirming an exclusion.
6. Under **Advanced rules**, duplicate a rule set, adjust thresholds or formulas, and simulate it. Compare results with the current set. Replay a past review to inspect its recorded evidence. Saving, activation and execution are separate actions. Review automated actions before enabling them.

## Publishing and recovery

Choose **Publish subscription**, a client and a single-hop or chain profile. Select a template and review filters, groups, DNS behavior, routing and fallback policies. Inspect skipped nodes and compatibility warnings. Verify experimental profiles in isolation, including behavior when both hops fail. Confirm only after reviewing the preview. The download URL and QR code grant access to the profile. Keep both private.

Use the subscription list to view configuration, copy the URL, manage scheduled updates or roll back when a previous version is available. Resetting a link invalidates the old one. A failed update can leave the last good version in service. Verify the timestamp and client connection after a change.
