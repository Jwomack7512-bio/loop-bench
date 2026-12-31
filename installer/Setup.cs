// Bundle the existing installer and Windows ZIP without a second compression pass.
// Compile with the .NET Framework C# compiler via package.ps1.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("Loop Bench Setup")]
[assembly: AssemblyProduct("Loop Bench")]

internal static class Setup {
    static void Extract(string folder, string name) {
        using (Stream input = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        using (FileStream output = new FileStream(Path.Combine(folder, name), FileMode.CreateNew))
            input.CopyTo(output, 1024 * 1024);
    }

    [STAThread]
    static int Main(string[] args) {
        string temporary = null;
        bool quiet = Array.Exists(args, a => a.Equals("/Q", StringComparison.OrdinalIgnoreCase));
        try {
            // Support the same extract-only option as the IExpress build.
            bool extract = Array.Exists(args, a => a.Equals("/C", StringComparison.OrdinalIgnoreCase));
            string target = Array.Find(args, a => a.StartsWith("/T:", StringComparison.OrdinalIgnoreCase));
            string folder;
            if (extract) {
                if (target == null || target.Length <= 3) throw new ArgumentException("Specify /T:folder for extraction.");
                folder = Path.GetFullPath(target.Substring(3));
            } else {
                temporary = Path.Combine(Path.GetTempPath(), "LoopBench-" + Guid.NewGuid().ToString("N"));
                folder = temporary;
            }
            Directory.CreateDirectory(folder);
            Extract(folder, "payload.zip");
            Extract(folder, "install.ps1");
            Extract(folder, "setup.cmd");
            if (extract) return 0;

            var start = new ProcessStartInfo(
                Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"),
                "-NoProfile -ExecutionPolicy Bypass -File \"" + Path.Combine(folder, "install.ps1") + "\"");
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.WorkingDirectory = folder;
            using (Process process = Process.Start(start)) {
                process.WaitForExit();
                return process.ExitCode;
            }
        } catch (Exception ex) {
            if (!quiet) MessageBox.Show(ex.Message, "Loop Bench Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        } finally {
            if (temporary != null && Directory.Exists(temporary)) {
                try { Directory.Delete(temporary, true); } catch (IOException) {} catch (UnauthorizedAccessException) {}
            }
        }
    }
}