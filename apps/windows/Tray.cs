using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

namespace Yochacha {
    // Gateway presence is a display hint, not a reachability check. Keep
    // addresses on isolated LANs and virtual switches available for copying.
    sealed class AccessAddress {
        internal readonly string Name,Url;
        internal readonly int Priority;
        internal AccessAddress(string name,IPAddress address,bool gateway,int port) {
            Name=name;
            bool ipv6=address.AddressFamily==AddressFamily.InterNetworkV6;
            Priority=(gateway?0:2)+(ipv6?1:0);
            string host=ipv6?"["+address+"]":address.ToString();
            Url="http://"+host+":"+port+"/";
        }
    }

    sealed class Tray : ApplicationContext {
        static readonly string Id = @"Local\" + Profile.Name + "." + WindowsIdentity.GetCurrent().User.Value;
        static readonly string Startup = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), Profile.Name + ".lnk");
        readonly Profile profile;
        readonly NotifyIcon icon = new NotifyIcon();
        readonly Icon trayImage = DesktopStyle.TrayIcon();
        readonly ContextMenuStrip menu = new ContextMenuStrip();
        readonly TrayRenderer renderer = new TrayRenderer();
        readonly Timer timer = new Timer { Interval=250 };
        readonly Timer sampleTimer = new Timer { Interval=1000 };
        readonly ServiceUsage usage = new ServiceUsage();
        readonly ToolStripMenuItem status = new ToolStripMenuItem { Enabled=false };
        readonly ToolStripMenuItem metrics = new ToolStripMenuItem("CPU    —      内存    —") { Enabled=false };
        readonly ToolStripMenuItem addresses = new ToolStripMenuItem("复制访问地址");
        readonly ToolStripMenuItem auto = new ToolStripMenuItem("登录 Windows 时启动");
        readonly ToolStripMenuItem cancel = new ToolStripMenuItem("取消等待");
        readonly EventWaitHandle stop, open, refused;
        readonly ConcurrentQueue<string> replies = new ConcurrentQueue<string>();
        Process child;
        bool disposed;
        volatile bool bindFailed;
        bool ready, launch, quitting, sent, installer, prompt;
        int newPort;
        DateTime retry;
        string Url { get { return "http://127.0.0.1:" + profile.Port + "/"; } }

        [STAThread]
        static int Main(string[] args) {
            try {
                DesktopStyle.EnableDpi();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                bool first;
                bool stopping = Array.IndexOf(args, "--stop") >= 0;
                using (var instance = new Mutex(true, Id, out first))
                using (var stop = new EventWaitHandle(false, EventResetMode.AutoReset, Id+".Stop"))
                using (var open = new EventWaitHandle(false, EventResetMode.AutoReset, Id+".Open"))
                using (var refused = new EventWaitHandle(false, EventResetMode.AutoReset, Id+".Cancel")) {
                    if (stopping) {
                        Package.Check();
                        if (first) return 0;
                        refused.Reset(); stop.Set();
                        try { return WaitHandle.WaitAny(new WaitHandle[]{instance,refused})==0 ? 0 : 1; }
                        catch (AbandonedMutexException) { return 1; }
                    }
                    bool silent = Array.IndexOf(args, "--startup") >= 0;
                    if (!first) {if(!silent) open.Set(); return 0;}
                    var profile = new Profile();
                    Directory.CreateDirectory(Profile.Root);
                    if (profile.SelectLibrary()) {
                        using (var tray = new Tray(profile,stop,open,refused)) {
                            tray.icon.Visible=true;
                            tray.Start(!silent);
                            tray.timer.Start();
                            Application.Run(tray);
                        }
                    }
                    instance.ReleaseMutex();
                }
                return 0;
            } catch (Exception e) { Report(e); return 1; }
        }
        static void Report(Exception error) {
            Log("Tray "+error.GetType().FullName+Environment.NewLine+error.StackTrace);
            Error(error.Message);
        }
        static void Error(string text) {
            MessageBox.Show(text,"Yochacha 私匣",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        }
        static void Run(Action action) {
            try { action(); } catch (Exception e) { Report(e); }
        }
        static void Show(string path) { Process.Start(new ProcessStartInfo(path){UseShellExecute=true}); }
        void State(string label) {
            status.Tag=label=="运行中"?Color.FromArgb(22,163,98):
                label=="端口不可用" || label=="服务已停止" || label=="启动失败"?Color.IndianRed:Color.DarkOrange;
            status.Text=label+" · "+profile.Port;
            icon.Text="私匣 · "+status.Text;
        }

        internal Tray(Profile p,EventWaitHandle stop,EventWaitHandle open,EventWaitHandle refused) {
            profile=p; this.stop=stop; this.open=open; this.refused=refused;
            menu.Opened+=renderer.OnOpened;
            addresses.DropDown.Opened+=renderer.OnOpened;
            metrics.Tag=usage;
            menu.Items.Add(status); menu.Items.Add(metrics); menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("打开私匣",null,delegate { Run(Browse); }).Tag="\uE80F";
            addresses.Tag="\uE8C8"; menu.Items.Add(addresses);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("修改端口…",null,delegate {
                if (!quitting) Run(delegate {
                    int port=PortDialog.Pick(p.Port);
                    if(port!=p.Port && !quitting) BeginStop(port,false);
                });
            }).Tag="\uE713";
            menu.Items.Add("打开图库目录",null,delegate { Run(()=>Show(p.Library)); }).Tag="\uE8B7";
            menu.Items.Add("查看运行日志",null,delegate { Run(()=>Show(Profile.Log)); }).Tag="\uE8A5";
            menu.Items.Add(new ToolStripSeparator());
            auto.Tag=TrayRenderer.LoginStart;
            auto.Click+=delegate { Run(ToggleStartup); }; menu.Items.Add(auto);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("重启服务",null,delegate { BeginStop(p.Port,false); }).Tag="\uE72C";
            cancel.Tag="\uE7A7"; cancel.Click+=delegate { Cancel(); }; cancel.Visible=false; menu.Items.Add(cancel);
            var exit=menu.Items.Add("退出私匣…",null,delegate { Run(RequestExit); });
            exit.Tag="\uE711";
            sampleTimer.Tick+=delegate { if(menu.Visible) SampleUsage(); };
            menu.Closed+=delegate { sampleTimer.Stop(); usage.Reset(); };
            menu.Opening+=delegate {
                auto.Checked=File.Exists(Startup);
                exit.Enabled=!quitting && !prompt;
                addresses.Enabled=Serving;
                if (addresses.Enabled) Run(Addresses);
                SampleUsage();
                renderer.Refresh(menu,addresses.DropDown);
                sampleTimer.Start();
            };
            icon.Icon=trayImage;
            icon.ContextMenuStrip=menu;
            icon.DoubleClick+=delegate { Run(Browse); };
            timer.Tick+=delegate { if(!prompt) Run(Tick); };
        }
        void SampleUsage() {
            usage.Read(child);
            status.AccessibleDescription=usage.Updated;
            metrics.AccessibleName="CPU "+usage.Cpu+"，内存 "+usage.Memory;
            if(SystemInformation.HighContrast) metrics.Text=metrics.AccessibleName;
            status.Invalidate();
            metrics.Invalidate();
        }
        bool Serving { get { return ready && !quitting && child!=null && !child.HasExited; } }
        void Browse() {
            if (Serving) Show(Url);
            else if (child==null) Start(true);
            else if (!quitting) launch=true;
        }
        void Addresses() {
            while(addresses.DropDownItems.Count!=0) addresses.DropDownItems[0].Dispose();
            AddAddress("本机",Url);
            var entries=new List<AccessAddress>();
            foreach (var nic in NetworkInterface.GetAllNetworkInterfaces()) {
                try {
                    if (nic.OperationalStatus!=OperationalStatus.Up || nic.NetworkInterfaceType==NetworkInterfaceType.Loopback) continue;
                    var properties=nic.GetIPProperties();
                    bool gateway=properties.GatewayAddresses.Count>0;
                    foreach (var ip in properties.UnicastAddresses) {
                        var a=ip.Address;
                        if (a.IsIPv6LinkLocal || a.ToString().StartsWith("169.254.",StringComparison.Ordinal)) continue;
                        entries.Add(new AccessAddress(nic.Name,a,gateway,profile.Port));
                    }
                } catch(NetworkInformationException) { continue; } // Adapter disappeared during enumeration.
            }
            foreach(var entry in entries.OrderBy(x=>x.Priority)) AddAddress(entry.Name,entry.Url);
        }
        void AddAddress(string name,string url) {
            var item=addresses.DropDownItems.Add(name+"   "+url,null,delegate { Run(()=>Clipboard.SetText(url)); });
            item.Tag=name=="本机"?"\uE7F4":"\uE774";
            item.ToolTipText=url;
        }
        void ToggleStartup() {
            if (File.Exists(Startup)) { File.Delete(Startup); return; }
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link=shell.CreateShortcut(Startup);
            link.TargetPath=Application.ExecutablePath; link.Arguments="--startup";
            link.WorkingDirectory=Application.StartupPath; link.Save();
        }
        static readonly object LogLock=new object();
        static void Log(string line) {
            if(String.IsNullOrEmpty(line)) return;
            lock(LogLock) {
                try {
                    if(File.Exists(Profile.Log) && new FileInfo(Profile.Log).Length>4*1024*1024) {
                        File.Delete(Profile.Log+".1"); File.Move(Profile.Log,Profile.Log+".1");
                    }
                    File.AppendAllText(Profile.Log,line+Environment.NewLine,Encoding.UTF8);
                } catch(IOException) {} catch(UnauthorizedAccessException) {}
            }
        }
        void Start(bool browse) {
            ready=false; bindFailed=false; launch=browse;
            State("正在启动");
            try {
                Profile.Check(profile.Library,true);
                var psi=new ProcessStartInfo(Path.Combine(Application.StartupPath,"yochacha.exe")) {
                    WorkingDirectory=Application.StartupPath, CreateNoWindow=true,UseShellExecute=false,
                    RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
                    StandardErrorEncoding=Encoding.UTF8, StandardOutputEncoding=Encoding.UTF8
                };
                foreach (string key in new[]{"MEDIA","BACKUPS","CDN_KEY","CDN_KEY_FILE","CDN_SOCKET","CDN_LOCAL","CDN_SITES","FPK"})
                    psi.EnvironmentVariables.Remove("YOCHACHA_"+key);
                psi.EnvironmentVariables["YOCHACHA_DATA"]=profile.Library;
                psi.EnvironmentVariables["YOCHACHA_WEB"]=Path.Combine(Application.StartupPath,"web");
                psi.EnvironmentVariables["YOCHACHA_TRAY"]="1";
#if TEST_BUILD
                psi.EnvironmentVariables["YOCHACHA_BIND"]="127.0.0.1:"+profile.Port;
#else
                psi.EnvironmentVariables["YOCHACHA_BIND"]="[::]:"+profile.Port;
#endif
                if(psi.EnvironmentVariables["YOCHACHA_SECURE"]!="1") psi.EnvironmentVariables["YOCHACHA_SECURE"]="0";
                var proc=new Process { StartInfo=psi };
                proc.OutputDataReceived+=(sender,e)=>{
                    if(e.Data=="BIND_FAILED") bindFailed=true;
                    else if(e.Data!=null) replies.Enqueue(e.Data);
                };
                proc.ErrorDataReceived+=(sender,e)=>Log(e.Data);
                proc.Start(); child=proc;
                proc.BeginOutputReadLine(); proc.BeginErrorReadLine();
            } catch(Exception e) { Log(e.Message); State("启动失败"); Error(e.Message); }
        }
        void Send(string cmd) {
            if(child==null || child.HasExited) return;
            try { child.StandardInput.WriteLine(cmd); child.StandardInput.Flush(); }
            catch(IOException e) { Log(e.Message); }
        }
        void RequestExit() {
            if(quitting || prompt) return;
            // PREPARE blocks new requests, so ask while the service is still live.
            // An installer stop and a service restart do not enter this path.
            prompt=true;
            try {
                using(var dialog=ChoiceDialog.ExitPrompt(child!=null && !child.HasExited)) {
                    if(dialog.ShowDialog()!=DialogResult.Yes) return;
                }
            } finally { prompt=false; }
            BeginStop(0,false);
        }
        void BeginStop(int port,bool setup) {
            if(quitting) {if(setup) refused.Set(); return;}
            quitting=true; newPort=port; installer=setup; retry=DateTime.UtcNow;
            State("正在检查任务"); cancel.Visible=true;
            if(child==null) FinishStop();
        }
        void Cancel() {
            if(sent || !quitting) return;
            Send("CANCEL"); quitting=false; cancel.Visible=false;
            if(installer) refused.Set();
            State(ready?"运行中":"正在启动");
        }
        void FinishStop() {
            if(newPort==0) {ExitThread();return;}
            sent=quitting=false; cancel.Visible=false;
            profile.Port=newPort; profile.Save(); Start(false);
        }
        void Tick() {
            if(stop.WaitOne(0)) {BeginStop(0,true);return;}
            if(open.WaitOne(0)) Browse();
            if(child==null) return;
            if(child.HasExited) {
                child.WaitForExit(); int code=child.ExitCode;
                child.Dispose(); child=null; ready=false;
                if(menu.Visible) { addresses.Enabled=false; SampleUsage(); }
                string unused; while(replies.TryDequeue(out unused)) {}
                if(quitting && sent && code==0) {FinishStop();return;}
                if(installer) refused.Set();
                sent=quitting=false; cancel.Visible=false;
                if(bindFailed) {
                    State("端口不可用");
                    Log("无法监听端口 "+profile.Port);
                    icon.ShowBalloonTip(5000,"私匣无法监听端口 "+profile.Port,
                        "请在托盘修改端口，或在端口可用后选择“重启服务”。",ToolTipIcon.Warning);
                } else {
                    State("服务已停止"); Log("服务退出 "+code);
                    icon.ShowBalloonTip(5000,"私匣未能继续运行","请查看运行日志。",ToolTipIcon.Warning);
                }
                return;
            }
            string line;
            while(replies.TryDequeue(out line)) {
                if(line=="READY") {
                    ready=true; State("运行中");
                    Run(profile.MarkReady);
                    if(launch && !quitting) Browse();
                } else if(quitting && !sent) {
                    if(line=="WAIT") {
                        State("等待关键任务结束"); retry=DateTime.UtcNow.AddMilliseconds(600);
                    } else if(line=="IDLE"||line=="CONFIRM") {
                        if(line=="CONFIRM") {
                            prompt=true;
                            DialogResult answer;
                            try {
                                answer=ChoiceDialog.Ask("任务进行中","仍在传输或处理媒体",
                                    "停止服务会断开所有设备。部分任务可能需要补传或重新授权。",
                                    "停止服务",safeCancel:true);
                            } finally { prompt=false; }
                            if(answer!=DialogResult.Yes){Cancel();return;}
                        }
                        sent=true; cancel.Visible=false; State("正在停止"); Send("STOP");
                    }
                }
            }
            if(quitting && !sent && ready && DateTime.UtcNow>=retry) {
                retry=DateTime.MaxValue; Send("PREPARE");
            }
        }
        protected override void Dispose(bool disposing) {
            // Both the WinForms message loop and the outer using block can
            // dispose this context. NotifyIcon clears its Icon during disposal.
            if(!disposing) { base.Dispose(false); return; }
            if(disposed) return;
            disposed=true;
            try {
                timer.Stop();
                sampleTimer.Stop();
                icon.Visible=false;
                icon.ContextMenuStrip=null;
                icon.Icon=null;
                icon.Dispose();
                trayImage.Dispose();
                menu.Dispose();
                renderer.Dispose();
                sampleTimer.Dispose();
                timer.Dispose();
            } finally { base.Dispose(true); }
        }
    }
}
