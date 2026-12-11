using System;
using System.IO;
using System.Collections.Generic;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;
using System.Runtime.InteropServices;

[assembly: AssemblyTitle("Leaf desktop Windows installer")]
[assembly: AssemblyDescription("Leaf desktop user-scoped installer (Windows 10 and 11, x64)")]
[assembly: AssemblyVersion("__LEAF_VERSION__.0")]

internal static class LeafWindowsSetup
{
    private const string PayloadName = "LeafPayload";
    private const string ExpectedSha256 = "__PAYLOAD_SHA256__";
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Leaf";
    private const string UninstallScript = @"$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'Programs\Leaf'
$exe = Join-Path $dir 'leaf-desktop.exe'
$previous = Join-Path $dir 'leaf-desktop.previous.exe'
$startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Leaf.lnk'
$lockPath = Join-Path $dir '.leaf-setup.lock'
$setupLock = [IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
if (Test-Path -LiteralPath $exe -PathType Leaf) { Remove-Item -LiteralPath $exe -Force }
if (Test-Path -LiteralPath $previous -PathType Leaf) { Remove-Item -LiteralPath $previous -Force }
if (Test-Path -LiteralPath $startMenu) { Remove-Item -LiteralPath $startMenu -Force }
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Leaf'
if (Test-Path -LiteralPath $registry) { Remove-Item -LiteralPath $registry -Recurse -Force }
Remove-Item -LiteralPath (Join-Path $dir 'uninstall-leaf.ps1') -Force
} finally { $setupLock.Dispose() }
Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
try { [IO.Directory]::Delete($dir,$false) } catch [IO.IOException] {}
";
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "/verify")
            return VerifyPayload() ? 0 : 2;
        if (args.Length == 1 && args[0] == "/self-test")
            return SelfTest() ? 0 : 7;
        if (args.Length != 0) return 3;
        if (!Environment.Is64BitOperatingSystem)
        {
            MessageBox.Show("Leaf requires a 64-bit Windows 10 or Windows 11 installation.", "Leaf Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 4;
        }
        DialogResult choice = MessageBox.Show(
            "Install Leaf desktop for this Windows user?\r\n\r\n" +
            "Leaf will be installed inside your local application data. No administrator rights are needed. " +
            "The app is unsigned and uses the Microsoft Edge WebView2 runtime.\r\n\r\n" +
            "Your existing Markdown files will not be changed by the installer.",
            "Leaf desktop setup", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
        if (choice != DialogResult.Yes) return 0;
        if (!VerifyPayload())
        {
            MessageBox.Show("The embedded Leaf executable did not pass its SHA-256 integrity check.", "Leaf Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 5;
        }
        try
        {
            Install();
            MessageBox.Show("Leaf installed successfully. Open it from the Start menu.\r\n\r\n" +
                "You can uninstall it from Windows Apps & features.", "Leaf Setup", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show("Leaf setup could not finish. Close any running Leaf window and try again. " +
                "Your personal Markdown documents have not been modified by the installer.\r\n\r\n" + error.Message,
                "Leaf Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 6;
        }
    }
    private static bool VerifyPayload()
    {
        try
        {
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(PayloadName))
            using (SHA256 sha = SHA256.Create())
            {
                if (stream == null || stream.Length < 1024) return false;
                byte[] hash = sha.ComputeHash(stream);
                StringBuilder sb = new StringBuilder(hash.Length * 2);
                foreach (byte b in hash) sb.Append(b.ToString("x2"));
                return string.Equals(sb.ToString(), ExpectedSha256, StringComparison.Ordinal);
            }
        }
        catch { return false; }
    }
    private static void Install()
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (string.IsNullOrWhiteSpace(local)) throw new IOException("No local application data directory");
        string folder = Path.Combine(local, "Programs", "Leaf");
        Directory.CreateDirectory(folder);
        RejectReparsePoint(folder);
        // FileShare.None serializes setup processes, including other sessions
        // using the same per-user install location.
        string lockPath = Path.Combine(folder, ".leaf-setup.lock");
        RejectReparsePoint(lockPath);
        using (FileStream setupLock = new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
        {
            InstallLocked(folder);
        }
    }

    private static void RejectReparsePoint(string path)
    {
        try
        {
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("An installation path is a symbolic link or reparse point.");
        }
        catch (FileNotFoundException) {}
        catch (DirectoryNotFoundException) {}
    }

    // Each mutation registers its inverse before execution. If rollback cannot
    // restore every managed resource, the transaction directory is retained.
    private static void RunTransaction(string recovery, Action<List<Action>> apply)
    {
        List<Action> undo = new List<Action>();
        bool retain = false;
        try { apply(undo); }
        catch (Exception original)
        {
            List<Exception> errors = new List<Exception>();
            for (int i = undo.Count - 1; i >= 0; i--)
            {
                try { undo[i](); }
                catch (Exception failure) { errors.Add(failure); }
            }
            if (errors.Count != 0)
            {
                retain = true;
                throw new IOException("Setup rollback was incomplete. Recovery files are preserved at " + recovery, original);
            }
            throw;
        }
        finally
        {
            if (!retain)
            {
                try { Directory.Delete(recovery, true); }
                catch (IOException) {}
                catch (UnauthorizedAccessException) {}
            }
        }
    }

    private static void PublishFile(string source, string destination, string recovery, List<Action> undo)
    {
        RejectReparsePoint(destination);
        string prefix = Path.Combine(recovery, Guid.NewGuid().ToString("N"));
        string snapshot = prefix + ".before";
        string displaced = prefix + ".displaced";
        bool existed = File.Exists(destination);
        if (existed) File.Copy(destination, snapshot, false);
        bool applied = false;
        undo.Add(delegate {
            if (!existed)
            {
                if (applied && File.Exists(destination)) File.Delete(destination);
                return;
            }
            if (!applied && !File.Exists(displaced) && File.Exists(destination)) return;
            string original = File.Exists(displaced) ? displaced : snapshot;
            string restore = prefix + ".restore";
            File.Copy(original, restore, false);
            if (File.Exists(destination))
                File.Replace(restore, destination, prefix + ".failed", false);
            else File.Move(restore, destination);
        });
        if (existed) File.Replace(source, destination, displaced, false);
        else File.Move(source, destination);
        applied = true;
    }

    private static readonly string[] RegistryNames = {
        "DisplayName", "DisplayVersion", "Publisher", "InstallLocation", "DisplayIcon",
        "NoModify", "NoRepair", "UninstallString"
    };
    private sealed class RegistrySnapshot
    {
        private readonly string path;
        private readonly bool existed;
        private readonly Dictionary<string, object> values = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, RegistryValueKind> kinds = new Dictionary<string, RegistryValueKind>(StringComparer.OrdinalIgnoreCase);
        public RegistrySnapshot(string path)
        {
            this.path = path;
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(path, false))
            {
                existed = key != null;
                if (key == null) return;
                HashSet<string> names = new HashSet<string>(key.GetValueNames(), StringComparer.OrdinalIgnoreCase);
                foreach (string name in RegistryNames)
                    if (names.Contains(name))
                    {
                        values.Add(name, key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames));
                        kinds.Add(name, key.GetValueKind(name));
                    }
            }
        }
        public void Restore()
        {
            bool removeEmpty = false;
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(path, true))
            {
                if (key == null && !existed) return;
                if (key == null) throw new IOException("Previous uninstall registration cannot be reopened.");
                foreach (string name in RegistryNames)
                {
                    if (values.ContainsKey(name)) key.SetValue(name, values[name], kinds[name]);
                    else key.DeleteValue(name, false);
                }
                removeEmpty = !existed && key.ValueCount == 0 && key.SubKeyCount == 0;
            }
            if (removeEmpty) Registry.CurrentUser.DeleteSubKey(path, false);
        }
    }

    private static void InstallLocked(string folder)
    {
        string recovery = Path.Combine(folder, ".leaf-setup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(recovery);
        RunTransaction(recovery, delegate(List<Action> undo) {
            string exe = Path.Combine(folder, "leaf-desktop.exe");
            string previous = Path.Combine(folder, "leaf-desktop.previous.exe");
            string uninstall = Path.Combine(folder, "uninstall-leaf.ps1");
            string shortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Leaf.lnk");
            string stagedExe = Path.Combine(recovery, "leaf-desktop.exe");
            string stagedScript = Path.Combine(recovery, "uninstall-leaf.ps1");
            string stagedShortcut = Path.Combine(recovery, "Leaf.lnk");
            string stagedPrevious = Path.Combine(recovery, "previous.exe");
            RejectReparsePoint(exe);
            RejectReparsePoint(previous);
            if (File.Exists(exe)) File.Copy(exe, stagedPrevious, false);
            using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream(PayloadName))
            using (FileStream output = new FileStream(stagedExe, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                if (payload == null) throw new IOException("Missing embedded executable");
                payload.CopyTo(output);
                output.Flush(true);
            }
            File.WriteAllText(stagedScript, UninstallScript, new UTF8Encoding(false));
            MakeShortcut(stagedShortcut, exe);
            RegistrySnapshot registration = new RegistrySnapshot(UninstallKey);
            PublishFile(stagedExe, exe, recovery, undo);
            PublishFile(stagedScript, uninstall, recovery, undo);
            PublishFile(stagedShortcut, shortcut, recovery, undo);
            undo.Add(registration.Restore);
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                if (key == null) throw new IOException("Cannot register uninstall");
                key.SetValue("DisplayName", "Leaf desktop");
                key.SetValue("DisplayVersion", "__LEAF_VERSION__");
                key.SetValue("Publisher", "lgg");
                key.SetValue("InstallLocation", folder);
                key.SetValue("DisplayIcon", exe);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("UninstallString", "\"powershell.exe\" -NoProfile -ExecutionPolicy Bypass -File \"" + uninstall + "\"");
            }
            if (File.Exists(stagedPrevious)) PublishFile(stagedPrevious, previous, recovery, undo);
        });
    }

    private static bool SelfTest()
    {
        string root = Path.Combine(Path.GetTempPath(), "leaf-setup-selftest-" + Guid.NewGuid().ToString("N"));
        string registryPath = @"Software\LeafSetupSelfTest\" + Guid.NewGuid().ToString("N");
        try
        {
            Directory.CreateDirectory(root);
            string original = Path.Combine(root, "original.txt");
            string created = Path.Combine(root, "created.txt");
            string recovery = Path.Combine(root, "transaction");
            Directory.CreateDirectory(recovery);
            File.WriteAllText(original, "before");
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(registryPath))
                key.SetValue("DisplayVersion", 17, RegistryValueKind.DWord);
            RegistrySnapshot registration = new RegistrySnapshot(registryPath);
            bool injected = false;
            try
            {
                RunTransaction(recovery, delegate(List<Action> undo) {
                    string a = Path.Combine(recovery, "a.txt"), b = Path.Combine(recovery, "b.txt");
                    File.WriteAllText(a, "after");
                    File.WriteAllText(b, "created");
                    PublishFile(a, original, recovery, undo);
                    PublishFile(b, created, recovery, undo);
                    undo.Add(registration.Restore);
                    using (RegistryKey key = Registry.CurrentUser.CreateSubKey(registryPath))
                    {
                        key.SetValue("DisplayVersion", "changed");
                        key.SetValue("Publisher", "new");
                    }
                    injected = true;
                    throw new InvalidOperationException("synthetic transaction failure");
                });
                return false;
            }
            catch (InvalidOperationException) {}
            if (!injected || File.ReadAllText(original) != "before" || File.Exists(created) || Directory.Exists(recovery)) return false;
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(registryPath))
                return key != null && (int)key.GetValue("DisplayVersion") == 17 &&
                    key.GetValueKind("DisplayVersion") == RegistryValueKind.DWord && key.GetValue("Publisher") == null;
        }
        catch { return false; }
        finally
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(registryPath, false); } catch {}
            try { if (Directory.Exists(root)) Directory.Delete(root, true); } catch {}
        }
    }
    private static void MakeShortcut(string shortcutPath, string target)
    {
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType == null) throw new IOException("Windows Shell shortcut support unavailable");
        object shell = Activator.CreateInstance(shellType);
        object shortcut = null;
        try
        {
            shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] {shortcutPath});
            Type shortcutType = shortcut.GetType();
            shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] {target});
            shortcutType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] {Path.GetDirectoryName(target)});
            shortcutType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] {"Leaf Markdown editor"});
            shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, new object[0]);
        }
        finally
        {
            if (shortcut != null && Marshal.IsComObject(shortcut)) Marshal.FinalReleaseComObject(shortcut);
            if (shell != null && Marshal.IsComObject(shell)) Marshal.FinalReleaseComObject(shell);
        }
    }
}
