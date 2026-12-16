// .NET Framework, installed with Windows. No elevated writes or system service.
using System;
using System.IO;
using System.Linq;
using System.Management;
using System.Text;
using System.Windows.Forms;

namespace Yochacha {
    sealed class Profile {
#if TEST_BUILD
        internal const string Name = "Yochacha-Lab2";
#else
        internal const string Name = "Yochacha";
#endif
        internal static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Name);
        internal static readonly string Log = Path.Combine(Root, "service.log");
        static readonly string Config = Path.Combine(Root, "desktop.txt");
        static readonly string Default = Path.Combine(Root, "Library");
        internal string Library;
        internal int Port = 4380;

        internal void Save() {
            string tmp = Path.Combine(Root, Guid.NewGuid() + ".tmp");
            try {
                File.WriteAllLines(tmp, new[]{ Library, Port.ToString() }, Encoding.UTF8);
                if (File.Exists(Config)) File.Replace(tmp, Config, null);
                else File.Move(tmp, Config);
            } finally { File.Delete(tmp); }
        }
        static bool Inside(string path, string parent) {
            return path.Equals(parent, StringComparison.OrdinalIgnoreCase) ||
                path.StartsWith(parent + @"\", StringComparison.OrdinalIgnoreCase);
        }
        static void CheckDisk(string drive) {
            var info = new DriveInfo(drive);
            if (info.DriveType != DriveType.Fixed || info.DriveFormat != "NTFS")
                throw new IOException("仅支持本地固定磁盘上的 NTFS 卷。");
            // USB enclosures can report DRIVE_FIXED. Check the backing disk as well.
            using (var logical = new ManagementObject("Win32_LogicalDisk.DeviceID='" + drive.Substring(0,2) + "'"))
            using (var parts = logical.GetRelated("Win32_DiskPartition")) {
                foreach (ManagementObject part in parts)
                using (var disks = part.GetRelated("Win32_DiskDrive"))
                foreach (ManagementObject disk in disks) {
                    if (String.Equals("USB", disk["InterfaceType"] as string, StringComparison.OrdinalIgnoreCase) ||
                        Convert.ToString(disk["PNPDeviceID"]).StartsWith("USB", StringComparison.OrdinalIgnoreCase))
                        throw new IOException("暂不支持外接磁盘。");
                }
            }
        }
        internal static void Check(string path, bool existing) {
            if (String.IsNullOrEmpty(path) || path.Length < 4 || path[1] != ':' || path[2] != '\\' ||
                !Char.IsLetter(path[0]) || path.Substring(2).Contains(":") || Path.GetFullPath(path) != path)
                throw new IOException("请选择本地磁盘上的专用文件夹。");
            if (Inside(Root, path) || (Inside(path, Root) && !Default.Equals(path, StringComparison.OrdinalIgnoreCase)))
                throw new IOException("图库不能与程序或配置目录重叠。");
            CheckDisk(Path.GetPathRoot(path));
            for (var dir = new DirectoryInfo(path); dir != null; dir = dir.Parent) {
                if (dir.Exists && (dir.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("请选择实际文件夹，不能使用链接或装入点。");
            }
            string marker = Path.Combine(path, ".yochacha-windows");
            if (existing && !File.Exists(marker)) throw new IOException("原图库不可用，请检查磁盘或重新定位原图库。");
            if (!File.Exists(marker)) {
                Directory.CreateDirectory(path);
                if (Directory.EnumerateFileSystemEntries(path).Any()) throw new IOException("请选择空文件夹。跨平台迁移请使用 .ycb 备份。");
                using (File.Open(marker, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) {}
            }
            foreach (string file in Directory.EnumerateFileSystemEntries(path))
                if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("图库包含链接，请检查目录。");
            string control = Path.Combine(path, "transfers", "control.sqlite");
            using (var file = File.Open(marker, FileMode.Open, FileAccess.ReadWrite, FileShare.Read)) {
                if (file.Length != 0 && (!File.Exists(control) || !Directory.Exists(Path.Combine(path, "objects"))))
                    throw new IOException("原图库缺少控制数据库或媒体目录，请检查磁盘和备份。");
            }
            if (File.Exists(control) && (File.GetAttributes(control) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("控制数据库不能使用链接。");
        }
        internal void MarkReady() {
            string marker = Path.Combine(Library, ".yochacha-windows");
            if (new FileInfo(marker).Length == 0)
                using (var file = File.Open(marker, FileMode.Open, FileAccess.Write, FileShare.Read)) {
                    file.WriteByte(1);
                    file.Flush(true);
                }
        }
        internal bool SelectLibrary() {
            bool existing = File.Exists(Config);
            if (existing) {
                string[] lines = File.ReadAllLines(Config, Encoding.UTF8);
                if (lines.Length != 2 || !Int32.TryParse(lines[1], out Port) || Port < 1 || Port > 65535)
                    throw new IOException("配置损坏，请检查 " + Config);
                Library = lines[0];
            } else {
                var choice = ChoiceDialog.Ask("首次启动","选择图库位置",
                    "默认位置\n"+Default+"\n\n数据库、媒体和备份将保存在一起。自选位置请使用本地固定 NTFS 磁盘上的空文件夹。\n\n服务会监听所有网卡。请在可信网络内立即完成初始化。",
                    "使用默认位置","选择文件夹…");
                if (choice == DialogResult.Cancel) return false;
                if (choice == DialogResult.Yes) Library = Default;
            }
            for (;;) {
                if (Library == null) {
                    using (var picker = new FolderBrowserDialog { Description = existing ? "重新定位原 Windows 图库" : "选择空文件夹作为图库" }) {
                        if (picker.ShowDialog() != DialogResult.OK) return false;
                        Library = picker.SelectedPath;
                    }
                }
                try { Check(Library, existing); Save(); return true; }
                catch (Exception e) {
                    var choice = ChoiceDialog.Ask("图库不可用","无法打开图库",e.Message,"重试","重新选择…");
                    if (choice == DialogResult.Cancel) return false;
                    if (choice == DialogResult.No) Library = null;
                }
            }
        }
    }
}
