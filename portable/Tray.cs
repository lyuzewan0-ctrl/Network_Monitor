using System;
using System.IO;
using System.Diagnostics;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;
using System.Globalization;
using Microsoft.Win32;
using System.Reflection;
[assembly: AssemblyTitle("Network Monitor")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

internal sealed class Tray : ApplicationContext {
    const string Title="Network Monitor";
    const string RunKey=@"Software\Microsoft\Windows\CurrentVersion\Run";
    static readonly string Root=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"app");
    static readonly string LoginCommand="\""+Application.ExecutablePath+"\" --login";
    readonly NotifyIcon icon=new NotifyIcon();
    readonly ToolStripMenuItem status=new ToolStripMenuItem();
    readonly ToolStripMenuItem dashboard,subscriptions,pause,chain,login;
    readonly Control dispatcher=new Control();
    Process process;
    bool quitting,paused,open,ready;
    string address, failure;

    static string L(string cn,string en) {
        return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName=="zh" ? cn : en;
    }
    static Process Create() {
        var info=new ProcessStartInfo(Path.Combine(Root,"node.exe"),"portable/launcher.mjs");
        info.WorkingDirectory=Root;
        info.UseShellExecute=false;
        info.CreateNoWindow=true;
        info.RedirectStandardInput=true;
        info.RedirectStandardOutput=true;
        info.RedirectStandardError=true;
        foreach(string key in new[]{"NODE_OPTIONS","NODE_PATH","NETWORK_MONITOR_CONFIG","NODE_TLS_REJECT_UNAUTHORIZED"})
            info.EnvironmentVariables.Remove(key);
        return new Process { StartInfo=info, EnableRaisingEvents=true };
    }
    static int Check() {
        using(var p=Create()) {
            p.Start();
            p.BeginErrorReadLine();
            string line;
            bool ok=false;
            while((line=p.StandardOutput.ReadLine())!=null) {
                if(line.StartsWith("READY ")) { ok=true; p.StandardInput.Close(); }
            }
            p.WaitForExit();
            return ok && p.ExitCode==0 ? 0 : 1;
        }
    }
    [STAThread] static int Main(string[] args) {
        bool check=Array.IndexOf(args,"--check")>=0;
        try {
            if(check) return Check();
            bool owner;
            using(var mutex=new Mutex(true,@"Local\NetworkMonitor.Portable",out owner)) {
                if(!owner) {
                    MessageBox.Show(L("已在运行，请从系统托盘打开。","Already running. Open the dashboard from the system tray."),Title);
                    return 0;
                }
                Application.EnableVisualStyles();
                Application.Run(new Tray(Array.IndexOf(args,"--login")<0));
                GC.KeepAlive(mutex);
            }
            return 0;
        } catch {
            if(!check) MessageBox.Show(L("请完整解压到可写的本地文件夹。","Extract the entire ZIP into a writable local folder."),Title);
            return 1;
        }
    }
    Tray(bool show) {
        dispatcher.CreateControl();
        var menu=new ContextMenuStrip();
        status.Enabled=false;
        menu.Items.Add(status);
        menu.Items.Add(new ToolStripSeparator());
        dashboard=new ToolStripMenuItem(L("打开监控看板","Open dashboard"),null,(s,e)=>Browse("/"));
        subscriptions=new ToolStripMenuItem(L("订阅管理","Subscriptions"),null,(s,e)=>Browse("/subscriptions"));
        chain=new ToolStripMenuItem(L("链式监控","Chain monitoring"),null,(s,e)=>{
            try { chain.Enabled=false; process.StandardInput.WriteLine("chain"); process.StandardInput.Flush(); }
            catch { Warn(L("服务正在退出。","Service is stopping.")); }
        });
        pause=new ToolStripMenuItem("",null,(s,e)=>{
            if(process==null) Launch(false);
            else { paused=true; Stop(); }
        });
        login=new ToolStripMenuItem(L("登录时启动","Start at sign-in"),null,(s,e)=>ToggleLogin());
        login.Checked=Equals(Registry.GetValue(@"HKEY_CURRENT_USER\"+RunKey,Title,null),LoginCommand);
        menu.Items.AddRange(new ToolStripItem[]{dashboard,subscriptions,chain,pause,login,new ToolStripSeparator()});
        menu.Items.Add(L("检查更新","Check for updates")+"  ·  1.0.0",null,(s,e)=>Link("https://github.com/lyuzewan0-ctrl/Network_Monitor/releases/latest"));
        menu.Items.Add(L("退出","Quit"),null,(s,e)=>{quitting=true;Stop();});
        icon.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        icon.ContextMenuStrip=menu;
        icon.DoubleClick+=(s,e)=>Browse("/");
        icon.Visible=true;
        Launch(show);
    }
    void ToggleLogin() {
        try {
            using(var key=Registry.CurrentUser.CreateSubKey(RunKey)) {
                var old=key.GetValue(Title);
                if(Equals(old,LoginCommand)) { key.DeleteValue(Title); login.Checked=false; }
                else if(old!=null) Warn(L("已有其他启动项，请先在旧版本中关闭。","Disable the other installation's sign-in entry first."));
                else { key.SetValue(Title,LoginCommand); login.Checked=true; }
            }
        } catch { Warn(L("无法更改启动项。","Cannot change sign-in settings.")); }
    }
    void Link(string url) {
        try { Process.Start(new ProcessStartInfo(url){UseShellExecute=true}); }
        catch { Warn(url); }
    }
    void Browse(string path) { if(ready) Link(address+path); }
    void Warn(string message) { MessageBox.Show(message,Title,MessageBoxButtons.OK,MessageBoxIcon.Warning); }
    void State(string text,bool active) {
        icon.Text=Title+" · "+text;
        status.Text=text;
        ready=dashboard.Enabled=subscriptions.Enabled=chain.Enabled=active;
        pause.Enabled=!quitting && (active || process==null);
        pause.Text=active ? L("暂停全部服务","Pause all services") : L("启动服务","Start services");
    }
    void Launch(bool show) {
        open=show;
        paused=false;
        failure="CONFIG";
        var p=process=Create();
        State(L("正在启动","Starting"),false);
        p.OutputDataReceived+=(s,e)=>{
            if(e.Data!=null) dispatcher.BeginInvoke(new Action(()=>{if(p==process && !paused && !quitting) Update(e.Data);}));
        };
        p.Exited+=(s,e)=>{
            p.WaitForExit();
            dispatcher.BeginInvoke(new Action(()=>Finished(p)));
        };
        try { p.Start(); p.BeginErrorReadLine(); p.BeginOutputReadLine(); }
        catch { Finished(p); }
    }
    void Update(string line) {
        string[] fields=line.Split(' ');
        int port;
        if(fields[0]=="READY" && fields.Length==3 && int.TryParse(fields[1],out port)) {
            address="http://127.0.0.1:"+port;
            chain.Checked=fields[2]=="1";
            State(L("运行中","Running"),true);
            if(open) {open=false; Browse("/");}
        } else if(fields[0]=="ERROR" && fields.Length==2) failure=fields[1];
        else {
            string text=line=="DOWNLOAD"?L("下载并校验 Concord","Downloading Concord"):
                line=="CHECK"?L("环境自检","Checking system"):
                line=="CHAIN"?L("切换链式监控","Updating chain monitor"):
                L("正在启动服务","Starting services");
            State(text,false);
            if(line=="DOWNLOAD" || (line=="CHECK" && open)) icon.ShowBalloonTip(4000,Title,text,ToolTipIcon.Info);
        }
    }
    void Finished(Process p) {
        if(process!=p) return;
        p.Dispose();
        process=null;
        if(quitting) {Stop();return;}
        State(paused?L("已暂停","Paused"):L("已停止","Stopped"),false);
        if(paused) return;
        string hint=L("检查解压目录和权限，修复后从托盘启动。","Check the extracted files and permissions, then retry from the tray.");
        if(failure=="PORT") hint=L("本地端口被占用。请检查已有服务或修改端口。","Local port in use. Check existing services or change ports.");
        if(failure=="DOWNLOAD" || failure=="KERNEL") hint=L("内核下载或校验失败。检查网络或按说明手动安装内核。","Kernel download or verification failed. Check your connection or install manually.");
        if(failure=="NETWORK") hint=L("未找到可用物理网卡。联网后请从托盘重试。","No physical network route. Connect and retry from the tray.");
        if(failure=="VAULT") hint=L("请检查 Windows PowerShell 和本机加密权限。","Check Windows PowerShell and DPAPI permissions.");
        Warn(failure+"\n"+hint);
    }
    void Stop() {
        if(process!=null) {
            State(L("正在安全停止","Stopping safely"),false);
            try { process.StandardInput.Close(); } catch {}
        } else if(quitting) {
            icon.Visible=false;
            icon.Dispose();
            dispatcher.Dispose();
            ExitThread();
        }
    }
}
