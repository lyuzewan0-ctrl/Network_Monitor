# Network Monitor

[简体中文](README.md) · [Install and upgrade](docs/INSTALL.en.md) · [User guide](docs/USAGE.en.md) · [Translate Network Monitor](docs/I18N.en.md)

Compare proxy reliability, latency and download speeds on your Windows PC. Open a node to inspect its history, exit IP and speed trends. Compare a single hop with an entry–exit pair before publishing a client profile.

**[Install Network Monitor Desktop v1.0.2 for Windows x64](https://github.com/lyuzewan0-ctrl/Network_Monitor/releases/download/v1.0.2/Network-Monitor-v1.0.2-win-x64-Setup.exe)** · Run Setup as your normal user. Node.js is included. Setup checks WebView2 and a fresh installation fetches and verifies Concord. Leave existing services running for automatic detection. [Install and recover](docs/INSTALL.en.md) · [Checksums](https://github.com/lyuzewan0-ctrl/Network_Monitor/releases/download/v1.0.2/SHA256SUMS.txt)

**[Portable v1.0.0 for Windows x64](https://github.com/lyuzewan0-ctrl/Network_Monitor/releases/tag/v1.0.0)** · Extract the entire `win-x64.zip` asset and run `Network Monitor.exe`. The first launch downloads and verifies Concord, then opens the dashboard. Node.js is bundled. Read the [startup, privacy and upgrade notes](portable/START.txt).

Choose **Manage pool** on the [single-hop](http://127.0.0.1:3012/?pool=1) or [chain](http://127.0.0.1:3012/chain?pool=1) dashboard. Move entries with the center arrows or drag them, then save once. New entries start unpinned. Click ☆ to pin or ★ to unpin, or select members to change them together. Adaptive concurrency is enabled unless you opted out. [Managing members, pauses and undo](docs/USAGE.en.md#manage-a-pool)

## Get started

Install Node.js 24 or later and the pinned Windows x64 core as described in the [installation guide](docs/INSTALL.en.md). In the project root run the following commands.

```powershell
npm ci --ignore-scripts
npm run doctor -- --require=subscriptions,collectors
```

Start `npm run subscriptions`, `npm run ordinary` and `npm run web` in separate terminals. Add an HTTPS source under [Subscriptions](http://127.0.0.1:3012/subscriptions), enable it and wait for verification. Use the language menu in the upper right to override the browser preference. Language resources work without an Internet connection.

## Understand the results

- Use [Single-hop monitoring](http://127.0.0.1:3012/) to compare failure rates and P95 latency over 6 hours, 24 hours or 7 days. Lower risk scores indicate more reliable nodes. New nodes need enough evidence to qualify for ranking.
- [Chain monitoring](http://127.0.0.1:3012/chain) groups paths by exit. Start the chain collector after configuring both entry and exit sources. [History](http://127.0.0.1:3012/history) includes earlier configurations.
- Scheduled speed tests are enabled on new installations. The default shared budget is 1,152 MiB per rolling 24 hours, with up to three tests every 15 minutes and 4 MiB per test. Speed tests and quality-based rotation have separate switches.
- Default routine rotation replaces the bottom 3% of unpinned members in each pool or exit group. Quality rotation reviews the previous seven days every four days and replaces the bottom 5% of eligible members. At least five valid speed tests are required. [Simulate a rule set](http://127.0.0.1:3012/rules) before activating it.
- [Publish a subscription](http://127.0.0.1:3012/chain-export) for your client. New subscriptions default to hourly updates. Check the [compatibility matrix](docs/multi-client-export.md) and verify experimental paths on an isolated device.
- Exit verification uses ipify and local [DB-IP](https://db-ip.com/) Lite data under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Locations are estimates. Optional IP reputation lookups are disabled by default and do not affect ranking.

Treat subscription links, QR codes, screenshots, runtime databases and local configuration as private. See [third-party notices](THIRD_PARTY_NOTICES.md).
