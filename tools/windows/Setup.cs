// Per-user installation. No service, registry startup entry or administrator rights.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

class Setup {
    const string Name = "YukiiFrame Editor";
    static void Extract(string target) {
        if (Directory.Exists(target) || File.Exists(target))
            throw new IOException("目标版本已存在，未覆盖任何文件。");
        string full = Path.GetFullPath(target);
        string stage = full + ".staging-" + Guid.NewGuid().ToString("N");
        Directory.CreateDirectory(stage);
        using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Editor.zip"))
        using (var archive = new ZipArchive(stream, ZipArchiveMode.Read)) {
            foreach (var entry in archive.Entries) {
                string file = Path.GetFullPath(Path.Combine(stage, entry.FullName));
                if (!file.StartsWith(stage + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("安装包路径无效。");
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                entry.ExtractToFile(file);
            }
        }
        Directory.Move(stage, full);
    }

    [STAThread]
    static int Main(string[] args) {
        bool extractOnly = args.Length == 2 && args[0] == "--extract";
        try {
            if (extractOnly) { Extract(args[1]); return 0; }
            if (args.Length != 0) return 2;
            Application.EnableVisualStyles();
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "YukiiFrame", "Editor");
            string target = Path.Combine(root, "App-" + Guid.NewGuid().ToString("N").Substring(0, 10));
            if (MessageBox.Show("安装到当前用户目录并创建桌面快捷方式？\n\n" + root +
                "\n\n内含 Python 和剪辑依赖。视频导出需另装 FFmpeg 与 FFprobe。此版本不包含模型推理。\n\n项目保存在 Data 子目录，更新保留旧版程序与项目。",
                Name, MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return 0;
            Extract(target);
            string start = Path.Combine(target, "Editor.cmd");
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic shortcut = shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Name + ".lnk"));
            shortcut.TargetPath = start;
            shortcut.WorkingDirectory = target;
            shortcut.Save();
            if (MessageBox.Show("安装完成。现在打开 YukiiFrame 吗？\n如有旧窗口，请先退出旧服务。", Name,
                MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                Process.Start(new ProcessStartInfo(start) { WorkingDirectory = target, UseShellExecute = true });
            return 0;
        } catch (Exception ex) {
            if (!extractOnly) MessageBox.Show(ex.Message, Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
