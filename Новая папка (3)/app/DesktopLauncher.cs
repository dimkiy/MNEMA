using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

internal static class DesktopLauncher {
    const string Address = "http://127.0.0.1:7314";
    static bool Ready() {
        try {
            var request = WebRequest.CreateHttp(Address + "/identity");
            request.Proxy = null;
            request.Timeout = 350;
            using (var response = request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
                return reader.ReadToEnd() == "mnema-core-desktop-v1";
        } catch (WebException) { return false; }
    }
    [STAThread]
    static void Main() {
        try {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            if (!Ready()) {
                var info = new ProcessStartInfo(Path.Combine(root, @"runtime\node.exe"), "desktop.mjs");
                info.WorkingDirectory = Path.Combine(root, "app");
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                using (var node = Process.Start(info)) {
                    for (int attempt = 0; attempt < 60 && !Ready() && !node.HasExited; attempt++) Thread.Sleep(100);
                }
                if (!Ready()) throw new Exception("Не удалось запустить MNEMA. Проверьте, свободен ли порт 7314, и распакован ли архив целиком.");
            }
            foreach (var folder in new[]{Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles,Environment.SpecialFolder.LocalApplicationData}) {
                string edge = Path.Combine(Environment.GetFolderPath(folder), @"Microsoft\Edge\Application\msedge.exe");
                if (File.Exists(edge)) {
                    Process.Start(edge, "--app=" + Address);
                    return;
                }
            }
            Process.Start(Address);
        } catch (Exception error) { MessageBox.Show(error.Message, "MNEMA Core", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }
}
