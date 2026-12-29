# Windows x64 portable build

For installation and private data migration, read [START.txt](START.txt).

Use a clean Git checkout, Windows x64, PowerShell 7.2+, .NET Framework 4.8 with its C# compiler, and the official Node.js 24.18.0 x64 distribution with npm. The script checks the Node executable and license against pinned digests and installs production packages from the repository lockfile with lifecycle scripts disabled.

Run in the repository root. Use a new output directory for each build.

~~~powershell
.\portable\build.ps1 -OutputDirectory ..\out
Expand-Archive ..\out\Network-Monitor-v1.0.0-win-x64.zip ..\trial
node portable/smoke.mjs '..\trial\Network Monitor'
~~~

The test requires Internet access for the pinned Concord download and a working Windows network interface. It creates an isolated installation on loopback ports 43172–43174, clears Node from the child search path, exercises the service stack and tests the compiled launcher in headless mode. Never publish or reuse the test extraction. Only distribute the original ZIP and SHA256SUMS.txt.

Launch with no arguments for the tray and dashboard. The optional sign-in entry uses --login to suppress browser launch. The --check switch starts the real services, waits for local readiness and then stops them. Use it only on a disposable installation. No scheduled tasks or machine-wide services are installed.

The app folder holds the original service layout so the same Windows ACL, DPAPI, database and kernel checks apply. The tray only sends a chain toggle and closes the pipe on shutdown. The supervisor starts each service in order and closes IPC to invoke its normal shutdown handler. The update menu opens GitHub Releases. Upgrades are manual.
