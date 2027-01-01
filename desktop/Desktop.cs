using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Reflection;
[assembly: AssemblyTitle("Network Monitor")]
[assembly: AssemblyVersion("1.0.2.0")]
[assembly: AssemblyFileVersion("1.0.2.0")]

internal sealed class Desktop : Form {
    const string Run=@"Software\Microsoft\Windows\CurrentVersion\Run";
    const string Latest="https://github.com/lyuzewan0-ctrl/Network_Monitor/releases/latest";
    static readonly string Command="\""+Application.ExecutablePath+"\" --login";
    readonly string hub=new Uri(Path.Combine(Services.Home,"welcome.html")).AbsoluteUri;
    readonly WebView2 view=new WebView2{Dock=DockStyle.Fill};
    readonly NotifyIcon tray=new NotifyIcon{Text="Network Monitor"};
    readonly Navigation rail;
    readonly System.Windows.Forms.Timer tick=new System.Windows.Forms.Timer{Interval=500};
    readonly EventWaitHandle quit=Services.Channel("quit"),show=Services.Channel("show");
    readonly JavaScriptSerializer json=new JavaScriptSerializer();
    string root,origin,phase="CHECK",page="/",theme,lang;
    string languageScript;
    bool busy,closing,first,external,online,waiting,refreshing;
    int ticks;
    string L(string zh,string en){return lang=="zh-CN"?zh:en;}
    bool Login {
        get{return Equals(Registry.GetValue(@"HKEY_CURRENT_USER\"+Run,Services.Name,null),Command);}
        set{using(var key=Registry.CurrentUser.CreateSubKey(Run)){
            if(value)key.SetValue(Services.Name,Command);
            else if(Login)key.DeleteValue(Services.Name,false);
        }}
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [STAThread] static int Main(string[] args){
        try{
            Directory.CreateDirectory(Services.State);
            string mode=args.Length==0?"":args[0];
            if(mode=="--host")return Services.Host();
            if(mode=="--upgrade" || mode=="--uninstall"){
                if(!Services.Stop(true))return 1;
                return mode=="--upgrade" && Directory.Exists(Path.Combine(Services.App,"mihomo-kuma","runtime"))
                    ?Services.Snapshot("upgrade"):0;
            }
            if(mode=="--exit"){Services.Signal("quit",true);return 0;}
            bool owner;
            using(var singleton=new Mutex(true,Services.Id+"ui",out owner)){
                if(!owner){if(mode!="--login")Services.Signal("show",true);return 0;}
                SetProcessDpiAwarenessContext(new IntPtr(-4));
                Application.EnableVisualStyles();
                using(var form=new Desktop(mode=="--login"))Application.Run(form);
            }
            return 0;
        } catch {
            if(args.Length==0)MessageBox.Show("请修复安装并检查 WebView2。\nRepair the installation and check WebView2.","Network Monitor");
            return 1;
        }
    }
    Desktop(bool login){
        Text="Network Monitor";
        lang=Services.Read("language",System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName=="zh"?"zh-CN":"en");
        theme=Services.Read("theme","auto");
        first=Services.Read("welcome","")!="done";
        waiting=!first;
        external=Services.Read("external","")!="";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition=FormStartPosition.CenterScreen;
        Size=new Size(1320,860);MinimumSize=new Size(800,550);
        Font=new Font("Segoe UI",10);
        rail=new Navigation(Navigate);
        // Start keyboard navigation on the pane, not the web page's skip link.
        rail.TabIndex=0;
        view.TabIndex=1;
        Controls.Add(view);Controls.Add(rail);
        ActiveControl=rail.Controls[0];
        Resize+=(s,e)=>FitNavigation();
        FitNavigation();
        tray.Icon=Icon;tray.DoubleClick+=(s,e)=>Reveal();tray.Visible=true;
        Menus();
        FormClosing+=(s,e)=>{
            if(!closing && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;Hide();view.Visible=false;}
        };
        FormClosed+=(s,e)=>{closing=true;tick.Stop();tray.Dispose();quit.Dispose();show.Dispose();};
        tick.Tick+=(s,e)=>{
            if(quit.WaitOne(0)){ExitApp();return;}
            if(show.WaitOne(0))Reveal();
            if(++ticks%(online?40:4)==0 && !busy && !refreshing)RefreshState();
        };
        Shown+=async(s,e)=>{
            if(login && !first){Hide();view.Visible=false;}
            tick.Start();
            try{
                var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Services.State,"Browser"));
                await view.EnsureCoreWebView2Async(env);
                if(closing)return;
                var core=view.CoreWebView2;
                core.SourceChanged+=(a,b)=>MarkPage();
                core.HistoryChanged+=(a,b)=>MarkPage();
                core.Settings.AreHostObjectsAllowed=false;
                core.Settings.AreDevToolsEnabled=false;
                core.Settings.IsWebMessageEnabled=true;
                PaintTheme();
                await ApplyLanguage();
                core.NewWindowRequested+=(a,b)=>{
                    b.Handled=true;
                    if(Local(b.Uri))core.Navigate(b.Uri);
                    else if(b.IsUserInitiated && b.Uri.StartsWith("https://",StringComparison.OrdinalIgnoreCase)
                        && MessageBox.Show(this,L("在浏览器打开外部网页？","Open external site in browser?")+"\n"+new Uri(b.Uri).Host,Text,MessageBoxButtons.YesNo)==DialogResult.Yes)Browse(b.Uri);
                };
                core.NavigationStarting+=(a,b)=>{b.Cancel=b.Uri!=hub && !Local(b.Uri);};
                core.PermissionRequested+=(a,b)=>{if(b.PermissionKind!=CoreWebView2PermissionKind.ClipboardRead)b.State=CoreWebView2PermissionState.Deny;};
                core.WebMessageReceived+=(a,b)=>{
                    if(b.Source==hub && core.Source==hub && !closing)Action(b.TryGetWebMessageAsString());
                };
                core.NavigationCompleted+=async(a,b)=>{
                    if(closing)return;
                    if(core.Source==hub){Render();return;}
                    if(!Local(core.Source))return;
                    if(!b.IsSuccess){core.Navigate(hub);online=false;return;}
                    try{
                        var selected=await core.ExecuteScriptAsync("localStorage.getItem('network-monitor-language')");
                        if(selected=="\"en\""||selected=="\"zh-CN\""){
                            if(lang!=selected.Trim('"')){
                                lang=selected.Trim('"');Services.Save("language",lang);Menus();
                                await ApplyLanguage();
                            }
                        }
                        MarkPage();
                    }catch(Exception){if(!closing)Notify(L("显示设置未能应用","Display preference unavailable"));}
                };
                core.Navigate(hub);
                await Connect();
            } catch {if(!closing)MessageBox.Show(L("初始化失败，请重新安装并检查 WebView2。","Could not initialize. Repair WebView2 and reinstall."),Text);}
        };
    }
    bool Dark{get{return theme=="dark" || (theme=="auto" && Equals(0,Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize","AppsUseLightTheme",1)));}}
    bool Local(string url){return origin!=null && url!=null && url.StartsWith(origin+"/",StringComparison.OrdinalIgnoreCase);}
    void Reveal(){
        if(!Visible)ActiveControl=rail.Controls[0];
        Show();view.Visible=true;
        if(WindowState==FormWindowState.Minimized)WindowState=FormWindowState.Normal;
        Activate();
    }
    void ExitApp(){closing=true;Close();}
    void Notify(string message){tray.ShowBalloonTip(4500,"Network Monitor",message,ToolTipIcon.Info);}
    void Browse(string uri){try{Process.Start(new ProcessStartInfo(uri){UseShellExecute=true});}catch{Notify(L("无法打开链接","Cannot open link"));}}
    [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr window,int attribute,ref int data,int size);
    void FitNavigation(){
        if(rail==null || closing)return;
        using(var g=CreateGraphics())rail.Fit(ClientSize.Width,(int)g.DpiX);
    }
    void PaintTheme(){
        int value=Dark?1:0;
        if(DwmSetWindowAttribute(Handle,20,ref value,4)!=0)DwmSetWindowAttribute(Handle,19,ref value,4);
        rail.Theme(Dark,lang=="zh-CN");
        BackColor=rail.BackColor;
        // Windows 11 caption and text colors. Older systems keep their native caption.
        int caption=SystemInformation.HighContrast?-1:ColorTranslator.ToWin32(BackColor);
        int ink=SystemInformation.HighContrast?-1:ColorTranslator.ToWin32(rail.ForeColor);
        DwmSetWindowAttribute(Handle,35,ref caption,4);
        DwmSetWindowAttribute(Handle,36,ref ink,4);
        view.DefaultBackgroundColor=BackColor;
        var menu=tray.ContextMenuStrip;
        if(menu!=null){
            menu.ForeColor=rail.ForeColor;
            menu.Renderer=SystemInformation.HighContrast?(ToolStripRenderer)new ToolStripSystemRenderer():
                new ToolStripProfessionalRenderer(new TrayColors(Dark)){RoundedEdges=false};
        }
        if(view.CoreWebView2!=null)
            view.CoreWebView2.Profile.PreferredColorScheme=Dark?CoreWebView2PreferredColorScheme.Dark:CoreWebView2PreferredColorScheme.Light;
    }
    protected override void WndProc(ref Message m){
        base.WndProc(ref m);
        if(closing || rail==null || !IsHandleCreated)return;
        if(m.Msg==0x02E0)FitNavigation();
        if(m.Msg==0x001A && theme=="auto"){
            BeginInvoke(new MethodInvoker(async delegate{
                if(closing || view.CoreWebView2==null)return;
                try{
                    PaintTheme();Render();await ApplyLanguage();
                    if(!closing && Local(view.CoreWebView2.Source))
                        await view.CoreWebView2.ExecuteScriptAsync("document.documentElement.classList.toggle('nm-dark',"+json.Serialize(Dark)+")");
                }catch(InvalidOperationException){}
            }));
        }
    }
    void Navigate(string route){
        if(closing || view.CoreWebView2==null)return;
        switch(route){
            case "back":if(view.CanGoBack)view.GoBack();break;
            case "hub":Center();break;
            case "browser":if(online)Browse(origin+(Local(view.CoreWebView2.Source)?new Uri(view.CoreWebView2.Source).AbsolutePath:"/"));break;
            default:Go(route);break;
        }
    }
    void MarkPage(){
        if(closing || view.CoreWebView2==null)return;
        string url=view.CoreWebView2.Source;
        rail.Mark(url==hub?"hub":Local(url)?new Uri(url).AbsolutePath:"",view.CanGoBack,online);
    }
    void Menus(){
        var menu=new ContextMenuStrip();
        menu.Items.Add(L("打开窗口","Show window"),null,(s,e)=>Reveal());
        menu.Items.Add(L("控制中心","Control center"),null,(s,e)=>{Reveal();Center();});
        menu.Items.Add(L("添加订阅","Add subscription"),null,(s,e)=>{Reveal();Go("/subscriptions");});
        menu.Items.Add(L("登录时启动","Start at sign-in"),null,(s,e)=>Action("login"));
        ((ToolStripMenuItem)menu.Items[3]).Checked=Login;
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(L("退出客户端，保留后台","Quit and keep monitoring"),null,(s,e)=>ExitApp());
        foreach(ToolStripItem item in menu.Items)if(item is ToolStripMenuItem)item.Padding=new Padding(6,6,10,6);
        var old=tray.ContextMenuStrip;tray.ContextMenuStrip=menu;if(old!=null)old.Dispose();
        PaintTheme();
    }
    void Center(){waiting=false;if(view.CoreWebView2!=null)view.CoreWebView2.Navigate(hub);}
    void Go(string path){
        if(!online || view.CoreWebView2==null){Center();return;}
        var current=view.CoreWebView2.Source;
        if(Local(current) && new Uri(current).PathAndQuery==path){view.Focus();return;}
        first=waiting=false;Services.Save("welcome","done");page=path;
        view.CoreWebView2.Navigate(origin+path+"#nm-language="+lang);
    }
    void Render(){
        MarkPage();
        if(closing || view.CoreWebView2==null || view.CoreWebView2.Source!=hub)return;
        view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new{lang,theme,dark=Dark,first,online,busy,external,phase,login=Login,origin,host=Services.Signal("stop",false),chain=phase.EndsWith(" 1")}));
    }
    async Task Connect(){
        busy=true;Render();
        try{
            bool detect=!File.Exists(Services.FileName("owned")) && !Services.Signal("stop",false);
            root=await Task.Run(()=>Services.Locate(detect));
            if(closing)return;
            if(root!=null && !String.Equals(root,Services.App,StringComparison.OrdinalIgnoreCase)){
                external=true;Services.Save("external",root);
            }
            if(!external && root==null && !Services.Signal("stop",false)){
                if(!File.Exists(Services.FileName("owned")) && File.Exists(Path.Combine(Services.App,"mihomo-kuma","runtime","subscriptions.dpapi")))throw new IOException();
                Services.Save("owned","1");Services.Start();
            }
            if(!File.Exists(Services.FileName("loginSet"))){Login=true;Services.Save("loginSet","1");Menus();}
        }catch{phase="CONFLICT";}finally{busy=false;}
        RefreshState();
    }
    async void RefreshState(){
        if(refreshing || closing || view.CoreWebView2==null)return;
        refreshing=true;
        bool was=online;
        try{
            if(external || Services.Signal("stop",false)){
                root=await Task.Run(()=>Services.Locate(false));
                if(closing || busy)return;
                online=root!=null;
                if(online)origin="http://127.0.0.1:"+Services.Port(root);
                phase=external?(online?"EXTERNAL":"OFFLINE"):Services.Read("status","CHECK");
                if(!external)online=online && phase.StartsWith("READY ");
            }else{
                online=false;if(phase!="CONFLICT")phase=Services.Read("status","STOPPED");
            }
            if(online && waiting)Go(page);
            if(was!=online)Notify(online?L("已连接本机监控","Connected to monitoring"):L("连接中断，请打开控制中心","Connection lost. Open Control center."));
        }catch{phase="CONFLICT";online=false;}
        finally{refreshing=false;if(!closing)Render();}
    }
    async Task ApplyLanguage(){
        var core=view.CoreWebView2;
        if(languageScript!=null)core.RemoveScriptToExecuteOnDocumentCreated(languageScript);
        string skin=File.ReadAllText(Path.Combine(Services.Home,"fluent.js"));
        string css=File.ReadAllText(Path.Combine(Services.Home,"fluent.css"));
        languageScript=await core.AddScriptToExecuteOnDocumentCreatedAsync(
            "if(window===top && location.hostname==='127.0.0.1' && location.hash.startsWith('#nm-language='))"+
            "localStorage.setItem('network-monitor-language',"+json.Serialize(lang)+");"+
            "if(window===top && location.hostname==='127.0.0.1')("+skin+")("+json.Serialize(css)+","+json.Serialize(Dark)+");");
    }
    string Diagnostics(){
        var result=new List<string>();
        result.Add("WebView2 · "+CoreWebView2Environment.GetAvailableBrowserVersionString());
        result.Add((external?L("原启动器","External"):L("自管后台","Desktop services"))+" · "+phase);
        if(online){
            foreach(string path in new[]{"/api/health","/api/subscriptions","/chain","/api/connectivity"}){
                var req=(HttpWebRequest)WebRequest.Create(origin+path);
                req.Proxy=null;req.Timeout=5000;req.AllowAutoRedirect=false;
                try{
                    using(var res=(HttpWebResponse)req.GetResponse())
                        result.Add(path+" · HTTP "+(int)res.StatusCode);
                }catch(WebException ex){
                    using(var res=ex.Response as HttpWebResponse)
                        result.Add(path+" · "+(res==null?"—":"HTTP "+(int)res.StatusCode));
                }
            }
        }
        if(!external){
            var info=Services.StartInfo("doctor.mjs --json --require=web,subscriptions,collectors,connectivity");
            info.RedirectStandardOutput=true;
            using(var p=Process.Start(info)){
                var report=json.Deserialize<Dictionary<string,object>>(p.StandardOutput.ReadToEnd());
                p.WaitForExit();
                if(report.ContainsKey("checks")){
                    var checks=(Dictionary<string,object>)report["checks"];
                    foreach(var key in new[]{"node","sqlite","dependencies","interface","vault","systemProxy","concord","proxyDependencies"})
                        if(checks.ContainsKey(key))result.Add(key+" · "+checks[key]);
                }else result.Add(L("请核对本地配置","Check local configuration"));
            }
        }
        return String.Join(Environment.NewLine,result);
    }
    async Task Updates(){
        using(var client=new WebClient()){
            client.Headers["User-Agent"]="Network-Monitor-Desktop";
            string body=await client.DownloadStringTaskAsync("https://api.github.com/repos/lyuzewan0-ctrl/Network_Monitor/releases/latest");
            string tag=(string)json.Deserialize<Dictionary<string,object>>(body)["tag_name"];
            Version next;
            if(!Version.TryParse(tag.TrimStart('v'),out next))throw new IOException();
            if(next>new Version("1.0.2")){
                if(MessageBox.Show(this,L("打开新版下载页？","Open the new release?")+" "+tag,Text,MessageBoxButtons.YesNo)==DialogResult.Yes)Browse(Latest);
            }else MessageBox.Show(this,L("当前已是最新版本。","You have the latest release."),Text);
        }
    }
    async void Action(string op){
        if(busy || closing)return;
        busy=true;Render();
        try{
            switch(op){
                case "dashboard":Go("/");break;
                case "add":Go("/subscriptions");break;
                case "login":Login=!Login;Services.Save("loginSet","1");Menus();break;
                case "en":case "zh-CN":lang=op;Services.Save("language",lang);Menus();await ApplyLanguage();break;
                case "diagnose":
                    string report=await Task.Run(()=>Diagnostics());
                    if(!closing)MessageBox.Show(this,report,L("诊断结果","Diagnostics"));
                    break;
                case "auto":case "light":case "dark":theme=op;Services.Save("theme",theme);PaintTheme();await ApplyLanguage();break;
                case "update":await Updates();break;
                case "release":Browse(Latest);break;
                case "open":if(online)Browse(origin+"/");break;
                case "chain":if(!external && online)Services.Signal("chain",true);break;
                case "repair":
                    if(!external && Services.Signal("stop",false) && !await Task.Run(()=>Services.Stop(false)))throw new IOException();
                    await Connect();break;
                case "stop":case "backup":case "restore":
                    if(external || !File.Exists(Services.FileName("owned")))return;
                    if(op=="restore" && MessageBox.Show(this,L("回到最近一次备份？当前状态会先另存。","Restore the latest backup? Current state will be saved separately."),Text,MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
                    bool running=Services.Signal("stop",false);
                    if(!await Task.Run(()=>Services.Stop(false)))throw new IOException();
                    online=false;
                    if(op!="stop"){
                        int rc=await Task.Run(()=>Services.Snapshot(op));
                        if(running && (rc==0 || op!="restore"))Services.Start();
                        if(rc!=0)throw new IOException();
                        Notify(L("操作完成，备份位于 Backups 文件夹。","Completed. Snapshots are in Backups."));
                    }
                    break;
                case "folder":
                    string folder=external?Services.Read("external",""):Services.Home;
                    if(Directory.Exists(folder))Browse(folder);
                    break;
            }
        }catch{MessageBox.Show(this,op=="update"?L("更新检查失败，可打开发布页。","Check failed. Try the releases page."):L("操作未完成，请检查服务、备份与磁盘空间。","Operation incomplete. Check services, backups and free space."),Text);}
        finally{busy=false;if(!closing){RefreshState();Render();}}
    }
}
