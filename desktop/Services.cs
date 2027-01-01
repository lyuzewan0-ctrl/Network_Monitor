using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class Services {
    internal static readonly string Home=AppDomain.CurrentDomain.BaseDirectory;
    internal static readonly string App=Path.Combine(Home,"app");
    internal static readonly string State=Path.Combine(Home,"User");
    internal const string Name="Network Monitor Desktop";
    internal static readonly string Id=@"Local\NetworkMonitor.Desktop."+WindowsIdentity.GetCurrent().User.Value+".";
    internal static string FileName(string key){return Path.Combine(State,key);}
    internal static string Read(string key,string fallback){
        try{return File.ReadAllText(FileName(key)).Trim();} catch(IOException){return fallback;}
    }
    internal static void Save(string key,string text){File.WriteAllText(FileName(key),text);}
    internal static bool Signal(string key,bool set){
        EventWaitHandle h;
        if(!EventWaitHandle.TryOpenExisting(Id+key,out h))return false;
        using(h){if(set)h.Set();return true;}
    }
    internal static EventWaitHandle Channel(string key){
        return new EventWaitHandle(false,EventResetMode.AutoReset,Id+key);
    }
    internal static ProcessStartInfo StartInfo(string args){
        var info=new ProcessStartInfo(Path.Combine(App,"node.exe"),args){
            WorkingDirectory=App,UseShellExecute=false,CreateNoWindow=true
        };
        foreach(string key in new[]{"NODE_OPTIONS","NODE_PATH","NETWORK_MONITOR_CONFIG","NODE_TLS_REJECT_UNAUTHORIZED"})
            info.EnvironmentVariables.Remove(key);
        return info;
    }
    internal static int Snapshot(string action){
        if(Signal("stop",false))return 1;
        using(var p=Process.Start(StartInfo("portable/snapshots.mjs "+action))){
            p.WaitForExit();return p.ExitCode;
        }
    }
    internal static void Start(){
        if(Signal("stop",false))return;
        Process.Start(new ProcessStartInfo(Application.ExecutablePath,"--host"){UseShellExecute=false,WorkingDirectory=Home}).Dispose();
    }
    internal static bool Stop(bool window){
        // The UI closes its event in FormClosed, before the CLR releases mapped DLLs.
        // Keep process handles so maintenance waits for actual exit, even without workers.
        var peers=new List<Process>();
        if(window){
            using(var self=Process.GetCurrentProcess()){
                foreach(var p in Process.GetProcessesByName(self.ProcessName)){
                    try{
                        if(p.Id!=self.Id && p.SessionId==self.SessionId &&
                            String.Equals(p.MainModule.FileName,Application.ExecutablePath,StringComparison.OrdinalIgnoreCase)){
                            peers.Add(p);continue;
                        }
                    }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
                    p.Dispose();
                }
            }
        }
        if(window)Signal("quit",true);
        for(int i=0;i<600;i++){
            bool ui=window && Signal("quit",true);
            if(!ui && !Signal("stop",true) && peers.All(p=>p.HasExited)){
                foreach(var p in peers)p.Dispose();
                return true;
            }
            Thread.Sleep(100);
        }
        return false;
    }
    internal static int Host(){
        bool owner;
        using(var mutex=new Mutex(true,Id+"host",out owner)){
            if(!owner || Read("external","")!="" || Read("owned","")!="1")return 0;
            using(var stop=Channel("stop"))
            using(var chain=Channel("chain")){
                for(int attempt=0;attempt<4;attempt++){
                    var info=StartInfo("portable/launcher.mjs --desktop");
                    info.RedirectStandardInput=info.RedirectStandardOutput=true;
                    bool ready=false;
                    Save("status","CHECK");
                    using(var p=new Process{StartInfo=info}){
                        p.OutputDataReceived+=(s,e)=>{
                            if(e.Data==null || !Regex.IsMatch(e.Data,@"^(READY \d+ [01]|(ERROR )?[A-Z]+)$"))return;
                            if(e.Data.StartsWith("READY "))ready=true;
                            try{Save("status",e.Data);}catch(IOException){}
                        };
                        p.Start();p.BeginOutputReadLine();
                        while(!p.WaitForExit(200)){
                            if(stop.WaitOne(0)){
                                p.StandardInput.Close();p.WaitForExit();Save("status","STOPPED");return 0;
                            }
                            if(chain.WaitOne(0))try{p.StandardInput.WriteLine("chain");}catch(IOException){}
                        }
                        p.WaitForExit();
                    }
                    if(!ready || stop.WaitOne(3000))break;
                }
                if(!Read("status","").StartsWith("ERROR"))Save("status","ERROR EXIT");
                return 1;
            }
        }
    }

    // Only accept loopback listeners with a matching Node command, account and workspace.
    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(IntPtr table,ref int size,bool sort,int family,int kind,uint reserved);
    static Dictionary<int,int> Listeners(){
        var result=new Dictionary<int,int>();
        int size=0;
        GetExtendedTcpTable(IntPtr.Zero,ref size,false,2,3,0);
        var data=Marshal.AllocHGlobal(size);
        try{
            if(GetExtendedTcpTable(data,ref size,false,2,3,0)!=0)throw new IOException();
            int count=Marshal.ReadInt32(data);
            for(int i=0;i<count;i++){
                int off=4+24*i;
                if(Marshal.ReadInt32(data,off+4)!=0x0100007f)continue;
                int port=Marshal.ReadByte(data,off+8)*256+Marshal.ReadByte(data,off+9);
                result[port]=Marshal.ReadInt32(data,off+20);
            }
        } finally {Marshal.FreeHGlobal(data);}
        return result;
    }
    internal static int Port(string root){
        string file=Path.Combine(root,"network-monitor.local.json");
        if(!File.Exists(file))return 3012;
        var config=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(file));
        if(!config.ContainsKey("ports"))return 3012;
        var ports=(Dictionary<string,object>)config["ports"];
        return ports.ContainsKey("web")?(int)ports["web"]:3012;
    }
    internal static string Locate(bool detect){
        string bound=Read("external","");
        var candidates=new List<string>();
        var listeners=Listeners();
        using(var query=new ManagementObjectSearcher("SELECT * FROM Win32_Process WHERE Name='node.exe'"))
        using(var rows=query.Get()){
            foreach(ManagementObject proc in rows){
                string cmd=proc["CommandLine"] as string;
                if(cmd==null || !listeners.ContainsValue(Convert.ToInt32(proc["ProcessId"])))continue;
                var m=Regex.Match(cmd,@"(?i)(?:\s|"")([a-z]:[\\/][^""]*?)[\\/]mihomo-kuma[\\/]stability-server\.mjs(?:\s|""|$)");
                string root;
                if(Regex.IsMatch(cmd,@"(?i)\s""?\.?[\\/]?mihomo-kuma[\\/]stability-server\.mjs""?(?:\s|$)")){
                    // fork() in the portable supervisor keeps a relative argv[1].
                    string executable=proc["ExecutablePath"] as string;
                    if(String.IsNullOrEmpty(executable))continue;
                    root=Path.GetDirectoryName(executable);
                }else if(m.Success)root=Path.GetFullPath(m.Groups[1].Value);
                else continue;
                if(!File.Exists(Path.Combine(root,"network-monitor.config.cjs")) || !Directory.Exists(Path.Combine(root,"mihomo-kuma","runtime")))continue;
                if(!String.IsNullOrEmpty(bound) && !String.Equals(bound,root,StringComparison.OrdinalIgnoreCase))continue;
                if(!detect && bound=="" && !String.Equals(App,root,StringComparison.OrdinalIgnoreCase))continue;
                var sid=new object[1];
                if(Convert.ToInt32(proc.InvokeMethod("GetOwnerSid",sid))!=0 || !Equals(sid[0],WindowsIdentity.GetCurrent().User.Value))continue;
                int port=Port(root),pid;
                if(!listeners.TryGetValue(port,out pid) || pid!=Convert.ToInt32(proc["ProcessId"]))continue;
                var request=(HttpWebRequest)WebRequest.Create("http://127.0.0.1:"+port+"/i18n.mjs");
                request.Proxy=null;request.AllowAutoRedirect=false;request.Timeout=3000;
                using(var res=request.GetResponse())
                using(var reader=new StreamReader(res.GetResponseStream())){
                    if(reader.ReadToEnd().Contains("network-monitor-language"))candidates.Add(root);
                }
            }
        }
        if(candidates.Count>1)throw new IOException("Multiple installations");
        return candidates.FirstOrDefault();
    }
}
