// Compile alongside apps/windows/*.cs with -main:TrayChecks. No UI or library required.
using System;
using System.Diagnostics;
using System.Linq;
using System.Net;
using System.Threading;
using Yochacha;

static class TrayChecks {
    static void Require(bool ok,string name) {
        if(!ok) throw new Exception(name);
    }
    [STAThread]
    static void Main() {
        if(Environment.OSVersion.Platform==PlatformID.Win32NT) {
            DesktopStyle.EnableDpi();
            System.Windows.Forms.Application.EnableVisualStyles();
            foreach(bool running in new[]{false,true}) {
                using(var dialog=ChoiceDialog.ExitPrompt(running)) {
                    Require(dialog.AcceptButton!=null && dialog.AcceptButton==dialog.CancelButton &&
                            dialog.CancelButton.DialogResult==System.Windows.Forms.DialogResult.Cancel,
                            "Exit must default to cancel");
                }
            }
            Console.WriteLine("PASS running and stopped exit prompts default to cancel");
            // Exercise WinForms loop shutdown followed by deterministic cleanup.
            // No notification icon is shown and no library or service is opened.
            using(var signal=new EventWaitHandle(false,EventResetMode.AutoReset))
            using(var tray=new Tray(new Profile(),signal,signal,signal))
            using(var timer=new System.Windows.Forms.Timer { Interval=100 }) {
                timer.Tick+=delegate { timer.Stop(); tray.ExitThread(); };
                timer.Start();
                System.Windows.Forms.Application.Run(tray);
                tray.Dispose();
            }
            Console.WriteLine("PASS WinForms loop exit and repeated tray disposal");
        }
        ushort port;
        foreach(var value in new[]{"","0","65536","100000","-1","80.5"," 80","1a"})
            Require(!PortDialog.Valid(value,out port),"Invalid port "+value);
        foreach(var value in new[]{"1","4380","65535"})
            Require(PortDialog.Valid(value,out port) && port==Int32.Parse(value),"Valid port "+value);
        Console.WriteLine("PASS port validation");
        var addresses=new[]{
            new AccessAddress("v6",IPAddress.Parse("2001:db8::1"),true,4380),
            new AccessAddress("isolated",IPAddress.Parse("172.16.0.1"),false,4380),
            new AccessAddress("v4",IPAddress.Parse("192.0.2.7"),true,14380)
        }.OrderBy(x=>x.Priority).ToArray();
        Require(addresses[0].Url=="http://192.0.2.7:14380/" &&
                addresses[1].Url=="http://[2001:db8::1]:4380/" &&
                addresses[2].Name=="isolated","Address priority");
        Console.WriteLine("PASS address priority and URL formatting");
        Require(ServiceUsage.Percent(2,1,4)==50 && ServiceUsage.Percent(30,1,8)==100 &&
            ServiceUsage.Percent(0,1,8)==0,"Processor normalization");
        var usage=new ServiceUsage();
        using(var first=Process.GetCurrentProcess())
        using(var reopened=Process.GetCurrentProcess()) {
            usage.Read(first);
            Require(usage.Cpu=="—" && usage.Memory!="—" && usage.Updated.Length==8,"Initial reading");
            string initial=usage.Updated;
            Thread.Sleep(1050);
            usage.Read(first);
            Require(usage.Updated!=initial && usage.Cpu.EndsWith("%"),"Timed reading");
            Console.WriteLine("PASS timed reading "+usage.Cpu+" "+usage.Memory);
            usage.Read(reopened);
            Require(usage.Cpu=="—","Stale CPU after restart");
            usage.Read(null);
            Require(usage.Cpu=="—" && usage.Memory=="—" && usage.Updated=="","Stopped service");
        }
        Console.WriteLine("PASS new process baseline and stopped service");
    }
}
