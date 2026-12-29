# Installing and upgrading on Windows x64

[简体中文](INSTALL.zh-CN.md) · [User guide](USAGE.en.md)

## Windows portable edition

Download the `win-x64.zip` asset and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/lyuzewan0-ctrl/Network_Monitor/releases/latest). Verify the ZIP with `Get-FileHash`, extract it to a private folder and run `Network Monitor.exe`. The launcher is unsigned. First launch downloads and verifies Concord. Use the tray for subscriptions, chains, pause and sign-in settings. Read the [startup and upgrade instructions](../portable/START.txt).

## Install from source

1. Install [Node.js 24+](https://nodejs.org/en/download) and extract a [source archive](https://github.com/lyuzewan0-ctrl/Network_Monitor/archive/refs/heads/main.zip) to a writable directory. Open PowerShell in the directory containing package.json.
2. Create `mihomo-kuma/runtime/kernel`. Download the [Concord v0.1.0+3 x64 executable](https://github.com/concord-net/concord/releases/download/v0.1.0%2B3/concord-v0.1.0.3-x86_64-pc-windows-msvc.exe) there without renaming it. Check the hash against [the kernel table](../AI_GUIDE.md#内核校验表). For Mihomo, use the matching pinned build and set `probeNetwork.kernel` to `mihomo` in the local configuration.
3. Run `npm ci --ignore-scripts` and `npm run doctor -- --require=subscriptions,collectors`. Resolve missing dashboard, subscription or collector dependencies before proceeding. The optional system network monitor needs `npm ci --prefix proxy-sync --ignore-scripts`.
4. Start `npm run subscriptions`, `npm run ordinary` and `npm run web` in separate terminals. Open [Subscriptions](http://127.0.0.1:3012/subscriptions). Configure an HTTPS source locally. Add an exit source before starting `npm run chain`. Use `npm run connectivity` for the optional network collector. For unattended operation see [background startup](../mihomo-kuma/BOOT-BACKGROUND.md).
5. Verify the selected window and last check time. If the dashboard shows resource keys, check the root dependencies and restart the web service. Do not expose the control dashboard to the Internet.

## Upgrade safely

Keep a private copy of the code, lockfiles, local settings, DPAPI files, generated profiles and startup configuration. Use SQLite online backups while collectors run. Verify each backup with `PRAGMA quick_check`. Keep the original Windows account for DPAPI. Prepare dependencies in a separate directory. Compare local patches before switching. Wait for an idle interval, stop affected workers using their existing manager, switch code and restart in the original order. Never run two schedulers against the same database.

Check service health, new collection rounds, publication links and settings. To roll back, stop the same workers, restore the previous code and dependencies, and restart. Keep the latest data unless recovery requires a separate verified database restore.

## Optional FlClash overlay

Install the matching official FlClash v0.9.6 Windows build. In a source checkout run `./flclash/native/prepare.ps1`, `./flclash/native/check.ps1`, `./flclash/native/build.ps1 -Preview`, then `./flclash/native/smoke.ps1 -Language en` with the monitor online. Add `-WithConnectivity` consistently for the optional network view. Build and package with `build.ps1` and `package.ps1` from that directory. Keep releases separate. The full client shares real settings and can change the active proxy. Close other full clients first. The read-only preview can run alongside the official client.
