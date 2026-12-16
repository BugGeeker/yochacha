using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;

namespace Yochacha {
    // Only the tray's own server process. Sample CPU time over a monotonic
    // interval, normalized to the total capacity of all logical processors.
    sealed class ServiceUsage {
        Process previous;
        long timestamp;
        TimeSpan processorTime;
        internal string Cpu { get; private set; }
        internal string Memory { get; private set; }
        internal string Updated { get; private set; }

        internal ServiceUsage() { Reset(); }
        internal void Reset() {
            previous=null;
            Cpu=Memory="—";
            Updated="";
        }
        internal static double Percent(double busySeconds,double elapsedSeconds,int processors) {
            return Math.Max(0,Math.Min(100,100*busySeconds/elapsedSeconds/processors));
        }
        internal void Read(Process service) {
            if(service==null) { Reset(); return; }
            try {
                service.Refresh();
                if(service.HasExited) { Reset(); return; }
                var busy=service.TotalProcessorTime;
                long now=Stopwatch.GetTimestamp();
                double mib=service.WorkingSet64/1048576.0;
                Memory=mib>=1024 ? (mib/1024).ToString("F2",CultureInfo.InvariantCulture)+" GB"
                    : mib.ToString("F1",CultureInfo.InvariantCulture)+" MB";
                Cpu="—";
                if(service==previous && now>timestamp) {
                    double seconds=(now-timestamp)/(double)Stopwatch.Frequency;
                    double usage=Percent((busy-processorTime).TotalSeconds,seconds,Environment.ProcessorCount);
                    Cpu=usage.ToString("F1",CultureInfo.InvariantCulture)+"%";
                }
                previous=service;
                processorTime=busy;
                timestamp=now;
                Updated=DateTime.Now.ToString("HH:mm:ss",CultureInfo.InvariantCulture);
            } catch(InvalidOperationException) { Reset(); }
              catch(Win32Exception) { Reset(); }
        }
    }
}
