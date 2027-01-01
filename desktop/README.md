# Network Monitor Desktop · Windows x64

[中文安装与恢复](../docs/INSTALL.zh-CN.md) · [Install and recover](../docs/INSTALL.en.md)

## Architecture and maintenance

The app uses .NET Framework 4.8 WinForms and the same [WebView2](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution) SDK as the FlClash host. The existing portable build already supplies a pinned Node executable, locked dependencies, the process supervisor, kernel verification and IPC shutdown. [Tauri 2](https://v2.tauri.app/start/prerequisites/) would add Rust and MSVC to this Windows-only build. Electron would ship another browser. The native tray and WebView2 approach lets the desktop and FlClash teams maintain a single web UI. [NSIS](https://nsis.sourceforge.io/Docs/Chapter4.html) handles per-user installation, shortcuts, registration and selective removal.

The UI singleton and the hidden worker host use different named mutexes. The host owns the launcher's stdin and closes it for graceful shutdown. Service locks and a port preflight protect each worker. A running stack that unexpectedly exits after readiness gets up to three retries. The current user Run entry starts the client at sign-in. Signing out stops user-session workers. Closing a window or exiting the UI keeps the worker host alive.

On first launch, Services.cs matches loopback listener PIDs with current-user Node command lines, the workspace, configured port and i18n module. It persists the external path in User/external. Offline external installations wait for their manager. They never fall back to starting workers in the desktop directory. Existing installations need to be running during first detection. Only the default local configuration file is inspected. Custom launch wrappers and alternate configuration paths may require manual reconciliation before setup.

The trusted control center is a local file with a restrictive CSP. Only messages from that exact document while it is active are accepted. No arbitrary command, file or URL arguments are accepted. The dashboard is restricted to the selected IPv4 loopback origin. Host objects are disabled. User-initiated HTTPS popups require confirmation. See [WebView2 security](https://learn.microsoft.com/microsoft-edge/webview2/concepts/security). Desktop appearance is applied through a constructed stylesheet in the top-level loopback document. The native pane uses [NavigationView breakpoints](https://learn.microsoft.com/windows/apps/design/controls/navigationview), [Segoe Fluent Icons](https://learn.microsoft.com/windows/apps/design/style/segoe-fluent-icons-font) with an MDL2 fallback, and Windows caption colors. Styling keeps the original control IDs, keyboard actions and CSP. The regular browser and FlClash keep their existing appearance and settings.

Setup stops managed services before upgrades. snapshots.mjs uses the SQLite online backup API, quick_check, SHA-256 and account/SYSTEM ACLs. Pending copies are excluded from rollback. Restore validates a separate staging tree, snapshots the current state, then renames the data roots. The previous roots remain in .before-* for recovery. If interrupted during file replacement, keep services stopped and recover the last verified complete set. Do not mix WALs from different checkpoints. The external manager is solely responsible for backup and recovery in attached mode. Silent install with /S does not launch the UI. Uninstall removes the packaged file list, shortcuts and sign-in registration, retaining user data, browser settings and snapshots.

## Rebuild

Use PowerShell 7.2+, official Windows Node.js 24.18.0 x64, the Framework64 C# compiler, a clean Git checkout and a fresh output directory. No npm lifecycle scripts run.

* Extract Microsoft.Web.WebView2 [1.0.3650.58](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3650.58). The build checks all three redistributable DLL hashes and ships Microsoft license and notice files.
* Download the [Evergreen bootstrapper](https://go.microsoft.com/fwlink/p/?LinkId=2124703). The build requires a valid Microsoft Corporation signature.
* Extract [NSIS 3.0.4.1](https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z) after checking the archive against [electron-builder's SHA512 pin](https://github.com/electron-userland/electron-builder/blob/v24.13.3/packages/app-builder-lib/src/targets/nsis/nsisUtil.ts). Expected SHA256 is 9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa.
* The desktop theme uses system fonts and local CSS. The Concord binary comes from its upstream release at first run. See [kernel versions](../AI_GUIDE.md#内核校验表).

~~~powershell
.\desktop\build.ps1 -OutputDirectory ..\dist -WebView ..\webview2 -Bootstrapper ..\MicrosoftEdgeWebview2Setup.exe -Nsis ..\nsis\Bin\makensis.exe
~~~

Run the isolated layout checks with <code>node --test desktop/appearance.test.mjs</code> after installing root dev dependencies. They use Edge or Chrome with intercepted requests, test all eight pages using the real styles and translations, and exercise the control center with a mock host. Set NM_BROWSER to override the browser path. Verify the live data tables and native pane separately in the installed client.

Run acceptance only on a disposable user profile without the desktop edition. It creates per-user registration and shortcuts, uses ports 43172–43174 and downloads Concord. It exercises real processes, a second install over a running stack, five databases, rollback and removal. Keep the original installer separate from test data.

~~~powershell
.\desktop\acceptance.ps1 -Installer ..\dist\Network-Monitor-v1.0.2-win-x64-Setup.exe -Trial ..\trial
~~~

For release, also run npm test with the pinned kernels, set NM_SING_BOX and NM_XRAY for optional wire tests, confirm the tray, launch a second instance, switch language and theme, and check the subscription form. For existing installations compare service PIDs, collection timestamps, publication link fingerprints and authenticated HEAD responses before and after attaching. Never log full links or commit runtime files.
