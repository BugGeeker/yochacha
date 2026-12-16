using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace Yochacha {
    // The installer may remove only a tree owned entirely by this package.
    static class Package {
        static void RequireRegular(string path) {
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("程序目录包含链接或装入点，请先检查 " + path);
        }
        static void CheckTree(string dir, HashSet<string> files) {
            foreach (string item in Directory.EnumerateFileSystemEntries(dir)) {
                RequireRegular(item);
                if (!files.Contains(item))
                    throw new IOException("发现不属于安装包的文件或目录，请先移出程序目录。\n" + item);
                if (Directory.Exists(item)) CheckTree(item, files);
            }
        }
        internal static void Check() {
            string app = Path.Combine(Profile.Root, "App");
            if (!String.Equals(Application.StartupPath, app, StringComparison.OrdinalIgnoreCase))
                throw new IOException("无法确认程序安装位置。");
            RequireRegular(Profile.Root);
            RequireRegular(app);
            string list = Path.Combine(app, ".yochacha-files");
            RequireRegular(list);
            var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string line in File.ReadAllLines(list, Encoding.UTF8))
                files.Add(Path.Combine(app, line));
            CheckTree(app, files);
        }
    }
}
