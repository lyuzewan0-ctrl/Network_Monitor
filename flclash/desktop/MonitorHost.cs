using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// The only command source is the native toolbar. The document has no IPC API.
internal sealed class MonitorHost : Form {
    static string LabelFor(string zh, string en) {
        return System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh" ? zh : en;
    }
    // Fields are populated by JavaScriptSerializer from the parent pipe.
#pragma warning disable 0649
    public sealed class Group {
        public string name, current;
        public string[] members;
        public bool select;
        public override string ToString() { return name; }
    }
    public sealed class Message {
        public string op, profile;
        public bool ok, canRefresh;
        public int x, y, width, height;
        public Group[] groups;
    }
#pragma warning restore 0649
    [DllImport("user32.dll")] static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr child);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);

    readonly WebView2 browser = new WebView2 { Dock = DockStyle.Fill };
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
    readonly ComboBox groups = Picker(LabelFor("策略组", "Group")), members = Picker(LabelFor("当前选择", "Current selection"));
    readonly Button pick = ActionButton(LabelFor("切换", "Switch")), refresh = ActionButton(LabelFor("更新订阅", "Update subscriptions"));
    readonly Button reload = ActionButton(LabelFor("刷新面板", "Refresh"));
    readonly Label notice = new Label { Dock = DockStyle.Top, Height = 28, Visible = false,
        BackColor = Color.FromArgb(235,245,255), TextAlign = ContentAlignment.MiddleCenter };
    readonly Timer clear = new Timer { Interval = 4500 };
    readonly Uri origin;
    Message state;
    bool busy, online;
    string offline;
#if SMOKE
    static void TraceTest(string info) {
        File.AppendAllText("panel-smoke.log", info + Environment.NewLine);
    }
#endif
    static ComboBox Picker(string label) {
        return new ComboBox { AccessibleName = label, DropDownStyle = ComboBoxStyle.DropDownList,
            IntegralHeight = false, DropDownHeight = 300, Dock = DockStyle.Fill, Margin = new Padding(4,5,4,2) };
    }
    static Button ActionButton(string label) {
        var b = new Button { Text = label, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            Dock = DockStyle.Fill, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(233,239,247),
            ForeColor = Color.FromArgb(28,65,109), Margin = new Padding(4,3,4,3), Cursor = Cursors.Hand };
        b.FlatAppearance.BorderSize = 0;
        return b;
    }
    MonitorHost(Uri address) {
        origin = address;
        TopLevel = false;
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        AutoScaleMode = AutoScaleMode.None;
        BackColor = Color.White;
        Font = new Font("Microsoft YaHei UI", 9F);
        var bar = new TableLayoutPanel { Dock = DockStyle.Top, RowCount = 1, ColumnCount = 5,
            Padding = new Padding(6,2,6,2), Height = Font.Height + 24 };
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 36));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 64));
        for (int i=2; i<5; ++i) bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        bar.Controls.AddRange(new Control[]{groups, members, pick, refresh, reload});
        Controls.Add(browser);
        Controls.Add(notice);
        Controls.Add(bar);
        groups.SelectedIndexChanged += delegate { Populate(); };
        members.SelectedIndexChanged += delegate { Buttons(); };
        pick.Click += delegate {
            Group g = groups.SelectedItem as Group;
            if (!busy && g != null && g.select && members.SelectedItem != null) {
                BeginAction(new {op="pick", profile=state.profile, group=g.name, member=members.SelectedItem});
            }
        };
        refresh.Click += delegate {
            if (!busy && state != null && state.canRefresh) BeginAction(new {op="refresh",profile=state.profile});
        };
        reload.Click += delegate {
            if (browser.CoreWebView2 == null) return;
            if (online) browser.Reload(); else browser.CoreWebView2.Navigate(origin.AbsoluteUri);
        };
        clear.Tick += delegate { clear.Stop(); Status(offline, false); };
        Buttons();
    }
    void Status(string text, bool temporary) {
        clear.Stop();
        notice.Text = text ?? "";
        notice.Visible = !String.IsNullOrEmpty(text);
        if (temporary) clear.Start();
    }
    void Send(object data) {
        Console.Out.WriteLine(json.Serialize(data));
        Console.Out.Flush();
    }
    void BeginAction(object action) {
        busy = true;
        Status(LabelFor("正在应用…", "Applying…"), false);
        Buttons();
        Send(action);
    }
    void Buttons() {
        Group g = groups.SelectedItem as Group;
        groups.Enabled = !busy && g != null;
        members.Enabled = !busy && g != null && g.select;
        pick.Enabled = members.Enabled && members.SelectedIndex >= 0 && members.Text != g.current;
        refresh.Enabled = !busy && state != null && state.canRefresh;
#if PREVIEW
        groups.Enabled = members.Enabled = pick.Enabled = refresh.Enabled = false;
#endif
    }
    void Populate() {
        Group g = groups.SelectedItem as Group;
        members.BeginUpdate();
        members.Items.Clear();
        if (g != null) {
            members.Items.AddRange(g.members);
            members.SelectedItem = g.current;
            members.DropDownWidth = Math.Max(360, members.Width);
        } else {
            members.Items.Add(LabelFor("请先在 FlClash 载入配置", "Load a profile in FlClash first"));
            members.SelectedIndex = 0;
        }
        members.EndUpdate();
        Buttons();
    }
    void UpdateGroups(Message next) {
#if PREVIEW
        next.groups = new [] { new Group {
            name = LabelFor("只读预览", "Read-only preview"), current = LabelFor("不接管当前代理", "Keep the current proxy"), members = new [] {LabelFor("不接管当前代理", "Keep the current proxy")}, select = false
        }};
#endif
        var last = state != null && state.profile == next.profile ? groups.Text : null;
        state = next;
        groups.BeginUpdate();
        groups.Items.Clear();
        groups.Items.AddRange(next.groups);
        var selected = next.groups.FirstOrDefault(g => g.name == last) ??
            next.groups.FirstOrDefault(g => g.name == "节点选择" || g.name.StartsWith("链式出口")) ??
            next.groups.FirstOrDefault(g => g.select) ?? next.groups.FirstOrDefault();
        groups.SelectedItem = selected;
        groups.DropDownWidth = Math.Max(260, groups.Width);
        groups.EndUpdate();
        Populate();
    }
    void HandleMessage(Message m) {
#if SMOKE
        TraceTest("received " + m.op);
#endif
        switch(m.op) {
            case "state": UpdateGroups(m); break;
            case "hide": Hide(); break;
            case "layout":
                if (m.x < 0 || m.y < 0 || m.width < 1 || m.height < 1) { Hide(); break; }
                SetWindowPos(Handle, IntPtr.Zero, m.x, m.y, m.width, m.height, 0x10);
                if (!Visible) Show();
                break;
            case "result":
                busy = false;
                Populate();
                Status(m.ok ? LabelFor("已更新", "Updated") : LabelFor("未能应用，请检查当前配置、网络或策略组", "Could not apply changes. Check the profile, network and group."), true);
#if SMOKE
                TraceTest(m.ok ? "ack" : "failed");
                if (m.ok && !refreshTested) {
                    refreshTested = true;
                    refresh.PerformClick();
                }
#endif
                break;
        }
    }
#if SMOKE
    bool refreshTested;
#endif
    bool Local(string target) {
        Uri uri;
        return Uri.TryCreate(target, UriKind.Absolute, out uri) && uri.Scheme == "http" &&
            uri.Host == "127.0.0.1" && uri.Port == origin.Port && uri.UserInfo.Length == 0;
    }
    async Task LoadBrowser() {
        string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "NetworkMonitor", "WebView2");
#if PREVIEW
        folder += "-Preview";
#endif
        var env = await CoreWebView2Environment.CreateAsync(null, folder);
        if (IsDisposed) return;
        await browser.EnsureCoreWebView2Async(env);
        var core = browser.CoreWebView2;
#if PREVIEW
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (sender, e) => {
            if (!Local(e.Request.Uri) || (e.Request.Method != "GET" && e.Request.Method != "HEAD")) {
                e.Response = env.CreateWebResourceResponse(new MemoryStream(), 403, "Read-only preview", "");
            }
        };
        core.DownloadStarting += (sender, e) => { e.Cancel = true; };
#endif
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.NavigationStarting += (s,e) => { e.Cancel = !Local(e.Uri); };
        core.NewWindowRequested += (s,e) => {
            e.Handled = true;
            if (Local(e.Uri)) core.Navigate(e.Uri);
        };
        core.PermissionRequested += (s,e) => { e.State = CoreWebView2PermissionState.Deny; };
        core.NavigationCompleted += (s,e) => {
            if (e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
            online = e.IsSuccess && e.HttpStatusCode < 400;
            offline = online ? null : string.Format(LabelFor("看板未连接 · 确认本机服务 {0} 在线后，点击「刷新面板」", "Dashboard offline. Check {0}, then click Refresh."), origin.Authority);
            Status(offline, false);
#if SMOKE
            TraceTest("navigation " + e.HttpStatusCode + " " + e.WebErrorStatus);
#endif
        };
#if SMOKE
        core.DOMContentLoaded += async (s,e) => {
            var valid = await core.ExecuteScriptAsync("!!document.querySelector('.app-nav a[href=\"/chain\"]')");
            TraceTest("dashboard=" + valid + " embedded=" + (GetParent(Handle) != IntPtr.Zero) +
                " visible=" + browser.Visible + " bounds=" + Bounds.ToString());
            if (members.Items.Count == 2 && !refreshTested) {
                members.SelectedIndex = 1;
                pick.PerformClick();
            }
        };
#endif
        core.ProcessFailed += (s,e) => {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) Close();
        };
        core.Navigate(origin.AbsoluteUri);
        Send(new {op="ready"});
    }
    void ReadInput() {
        try {
            var input = new Microsoft.Win32.SafeHandles.SafeFileHandle(GetStdHandle(-10), false);
            using (var reader = new StreamReader(new FileStream(input, FileAccess.Read), Encoding.UTF8)) {
                while (!IsDisposed) {
                    var line = reader.ReadLine();
                    if (line == null || IsDisposed) break;
                    var msg = json.Deserialize<Message>(line);
                    BeginInvoke(new Action(() => HandleMessage(msg)));
                }
            }
        } catch (Exception error) {
#if SMOKE
            TraceTest("pipe " + error.GetType().Name);
#endif
            Environment.ExitCode = error.HResult;
        }
        finally { if (!IsDisposed && IsHandleCreated) BeginInvoke(new Action(Close)); }
    }
    async void StartHost() {
        var pipe = new System.Threading.Thread(ReadInput) { IsBackground = true };
        pipe.Start();
        try { await LoadBrowser(); }
        catch (Exception error) {
#if SMOKE
            TraceTest("web " + error.GetType().Name + " " + error.HResult);
#endif
            Environment.ExitCode = error.HResult;
            if (!IsDisposed) Close();
        }
    }
    [STAThread] static int Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)));
        if (args.Length != 1) return 1;
        var parent = Process.GetProcessById(Int32.Parse(args[0]));
        parent.EnableRaisingEvents = true;
        parent.Exited += delegate { Environment.Exit(0); };
        var handle = parent.MainWindowHandle;
#if SMOKE
        TraceTest("start parent=" + (handle != IntPtr.Zero));
#endif
        if (handle == IntPtr.Zero) return 2;
        var port = Int32.Parse(File.ReadAllText("port.txt").Trim());
        if (port < 1 || port > 65535) return 2;
        using (var panel = new MonitorHost(new Uri("http://127.0.0.1:" + port + "/"))) {
            SetParent(panel.Handle, handle);
            if (GetParent(panel.Handle) != handle) return 2;
            panel.FormClosed += delegate { Application.ExitThread(); };
            panel.BeginInvoke(new Action(panel.StartHost));
            Application.Run();
            GC.KeepAlive(parent);
        }
        return Environment.ExitCode;
    }
}
