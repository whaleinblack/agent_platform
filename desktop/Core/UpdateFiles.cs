using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Threading;

namespace AgentDesk.Core
{
    // Shared by the app (prepare) and AgentDesk.Updater.exe (apply). Only program files are ever replaced;
    // user settings live in %APPDATA% and are never part of the package.
    [DataContract]
    public sealed class UpdatePlan
    {
        [DataMember] public string Root, Session, Version;
        [DataMember] public string[] Files;
        [DataMember] public int ProcessId;
        [DataMember] public long ProcessStarted;
        // Started without the user: no message box, and the window stays hidden if it was.
        [DataMember] public bool Auto, Minimized;
    }

    public static class UpdateFiles
    {
        public const long MaximumPackageBytes = 64L * 1024 * 1024;
        static readonly string[] ProgramFiles = { "AgentDesk.exe", "AgentDesk.exe.config", "AgentDesk.Updater.exe", "AgentDesk.pdb", "README.txt", "LET_AI_README.md", "LICENSE.txt", "THIRD_PARTY_NOTICES.txt" };

        static readonly string[] BridgeFiles = { "node.exe", "NODE_LICENSE.txt", "AGENT_PROTOCOL.md", "package.json" };

        public static bool Allowed(string relative)
        {
            var name = relative.Replace('\\', '/');
            // The local service: its modules and the bundled Node.js runtime.
            if (name.StartsWith("bridge/", StringComparison.OrdinalIgnoreCase))
            {
                var parts = name.Split('/');
                var file = parts[parts.Length - 1];
                return parts.Length == 2 && (file.EndsWith(".mjs", StringComparison.OrdinalIgnoreCase) || BridgeFiles.Contains(file, StringComparer.OrdinalIgnoreCase))
                    || parts.Length == 3 && (string.Equals(parts[1], "lib", StringComparison.OrdinalIgnoreCase) || string.Equals(parts[1], "integrations", StringComparison.OrdinalIgnoreCase)) && file.EndsWith(".mjs", StringComparison.OrdinalIgnoreCase);
            }
            if (name.Contains("/")) return false;
            return ProgramFiles.Any(file => string.Equals(name, file, StringComparison.OrdinalIgnoreCase));
        }
        public static string Within(string root, string relative)
        {
            if (string.IsNullOrWhiteSpace(relative) || Path.IsPathRooted(relative) || relative.IndexOf(':') >= 0) throw new InvalidDataException("Invalid path in update package.");
            var normalized = relative.Replace('\\', '/');
            if (normalized.Split('/').Any(part => part == "." || part == ".." || part.EndsWith(".") || part.EndsWith(" "))) throw new InvalidDataException("Update package path escapes its folder.");
            var prefix = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            var full = Path.GetFullPath(Path.Combine(prefix, relative));
            if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Update path is outside the program folder.");
            return full;
        }
        // OneDrive marks its ordinary folders and files as reparse points too. Those cloud tags do not redirect a path;
        // every other reparse point (symbolic link, junction, unknown) is treated as a link.
        static bool IsLink(string path)
        {
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0) return false;
            var handle = FindFirstFile(path, out var data);
            if (handle == new IntPtr(-1)) return true;
            FindClose(handle);
            return (data.Tag & 0xFFFF0FFF) != 0x9000001A;
        }
        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential, CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
        struct FindData
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
            public uint SizeHigh, SizeLow, Tag, Reserved;
            [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
            [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.ByValTStr, SizeConst = 14)] public string ShortName;
        }
        [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
        static extern IntPtr FindFirstFile(string path, out FindData data);
        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        static extern bool FindClose(IntPtr handle);
        public static void CheckNoLinks(string path)
        {
            for (var current = Path.GetFullPath(path); !string.IsNullOrEmpty(current); current = Path.GetDirectoryName(current))
                if ((File.Exists(current) || Directory.Exists(current)) && IsLink(current))
                    throw new IOException("The program folder contains a link; move the app to a normal folder.");
        }
        public static UpdatePlan Prepare(string zipPath, string session, string root, string version) => Prepare(zipPath, session, root, version, null);
        public static UpdatePlan Prepare(string zipPath, string session, string root, string version, Action<long, long> unpacked)
        {
            root = Path.GetFullPath(root);
            session = Path.GetFullPath(session);
            CheckNoLinks(root);
            CheckNoLinks(session);
            var payload = Path.Combine(session, "payload");
            Directory.CreateDirectory(payload);
            var files = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long bytes = 0;
            using (var zip = ZipFile.OpenRead(zipPath))
            {
                if (zip.Entries.Count > 200) throw new InvalidDataException("Too many files in update package.");
                var total = zip.Entries.Sum(entry => entry.Length);
                long done = 0;
                foreach (var entry in zip.Entries)
                {
                    var relative = entry.FullName.Replace('\\', '/');
                    Within(payload, relative.TrimEnd('/'));
                    if (relative.EndsWith("/")) continue;
                    if (!seen.Add(relative)) throw new InvalidDataException("Duplicate file in update package.");
                    bytes += entry.Length;
                    if (bytes > 256L * 1024 * 1024) throw new InvalidDataException("Update package is too large when extracted.");
                    if (!Allowed(relative)) continue;
                    var destination = Within(payload, relative);
                    Directory.CreateDirectory(Path.GetDirectoryName(destination));
                    entry.ExtractToFile(destination);
                    files.Add(relative);
                    done += entry.Length;
                    unpacked?.Invoke(done, total);
                }
            }
            foreach (var required in new[] { "AgentDesk.exe", "AgentDesk.Updater.exe" })
                if (!files.Contains(required, StringComparer.OrdinalIgnoreCase)) throw new InvalidDataException("Update package is missing " + required);
            if (!System.Version.TryParse(FileVersionInfo.GetVersionInfo(Path.Combine(payload, "AgentDesk.exe")).FileVersion, out var actual) || !System.Version.TryParse(version, out var wanted) || Normalize(actual) != Normalize(wanted))
                throw new InvalidDataException("Update package version does not match the manifest.");
            var process = Process.GetCurrentProcess();
            var plan = new UpdatePlan { Root = root, Session = session, Version = version, Files = files.ToArray(), ProcessId = process.Id, ProcessStarted = process.StartTime.ToUniversalTime().Ticks };
            Save(plan, Path.Combine(session, "plan.json"));
            return plan;
        }
        static Version Normalize(Version v) => new Version(v.Major, v.Minor, Math.Max(0, v.Build), Math.Max(0, v.Revision));
        public static void Save(UpdatePlan plan, string path) { using var file = File.Create(path); new DataContractJsonSerializer(typeof(UpdatePlan)).WriteObject(file, plan); }
        public static UpdatePlan Load(string path) { using var file = File.OpenRead(path); return (UpdatePlan)new DataContractJsonSerializer(typeof(UpdatePlan)).ReadObject(file); }

        // The helper is copied into the session so it can replace its own original.
        public static void Launch(UpdatePlan plan)
        {
            var helper = Path.Combine(plan.Root, "AgentDesk.Updater.exe");
            if (!File.Exists(helper)) throw new FileNotFoundException("AgentDesk.Updater.exe is missing; extract the full package again.", helper);
            var copied = Path.Combine(plan.Session, "update-helper.exe");
            File.Copy(helper, copied, true);
            Process.Start(new ProcessStartInfo(copied, "\"" + Path.Combine(plan.Session, "plan.json") + "\"") { UseShellExecute = false, WorkingDirectory = plan.Session, CreateNoWindow = true });
        }
        public static void WaitForExit(UpdatePlan plan)
        {
            Process process = null;
            try
            {
                process = Process.GetProcessById(plan.ProcessId);
                if (process.StartTime.ToUniversalTime().Ticks != plan.ProcessStarted) throw new IOException("The app process changed; check for updates again.");
                if (!process.WaitForExit(30000)) throw new IOException("The app did not exit; the update was stopped.");
            }
            catch (ArgumentException) { /* Already exited. */ }
            finally { process?.Dispose(); }
        }
        public static void Apply(UpdatePlan plan)
        {
            var root = Path.GetFullPath(plan.Root);
            var session = Path.GetFullPath(plan.Session);
            var updates = Path.Combine(root, ".updates") + Path.DirectorySeparatorChar;
            if (!session.StartsWith(updates, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Update session is not inside the program folder.");
            CheckNoLinks(root);
            CheckNoLinks(session);
            if (plan.Files == null || plan.Files.Length == 0 || plan.Files.Length > 200) throw new InvalidDataException("Invalid update file list.");
            var payload = Path.Combine(session, "payload");
            var backup = Path.Combine(session, "backup");
            Directory.CreateDirectory(backup);
            foreach (var relative in plan.Files)
            {
                if (!Allowed(relative)) throw new InvalidDataException("The update tried to change non-program files.");
                if (!File.Exists(Within(payload, relative))) throw new FileNotFoundException("Update file is missing.");
            }
            var changed = new List<string>();
            var existed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                foreach (var relative in plan.Files)
                {
                    var destination = Within(root, relative);
                    // Agent clients may be running the bundled runtime; leave identical files alone.
                    if (Same(Within(payload, relative), destination)) continue;
                    Directory.CreateDirectory(Path.GetDirectoryName(destination));
                    Directory.CreateDirectory(Path.GetDirectoryName(Within(backup, relative)));
                    if (File.Exists(destination)) { File.Copy(destination, Within(backup, relative), true); existed.Add(relative); }
                    Replace(Within(payload, relative), destination);
                    changed.Add(relative);
                }
                File.WriteAllText(Path.Combine(session, "result.txt"), "installed " + plan.Version);
            }
            catch (Exception error)
            {
                var failures = new List<string>();
                foreach (var relative in changed.AsEnumerable().Reverse())
                {
                    try
                    {
                        var destination = Within(root, relative);
                        if (existed.Contains(relative)) Replace(Within(backup, relative), destination);
                        else if (File.Exists(destination)) File.Delete(destination);
                    }
                    catch (Exception restore) { failures.Add(relative + ": " + restore.Message); }
                }
                var message = "Update failed. " + (failures.Count == 0 ? "The previous version was restored." : "Some files could not be restored; backup: " + backup + "\n" + string.Join("\n", failures)) + "\n" + error.Message;
                File.WriteAllText(Path.Combine(session, "result.txt"), message);
                throw new IOException(message, error);
            }
        }
        static bool Same(string a, string b)
        {
            if (!File.Exists(b) || new FileInfo(a).Length != new FileInfo(b).Length) return false;
            using var sha = System.Security.Cryptography.SHA256.Create();
            using var left = File.OpenRead(a);
            using var right = new FileStream(b, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return sha.ComputeHash(left).SequenceEqual(sha.ComputeHash(right));
        }
        // A running program cannot be overwritten, but Windows allows renaming it; the old copy is removed later.
        static bool MoveAside(string destination)
        {
            try { File.Move(destination, destination + ".old-" + Guid.NewGuid().ToString("N")); return true; }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { return false; }
        }
        // Finished update folders. One that is still in use goes next time.
        public static void RemoveSessions(string root)
        {
            var folder = Path.Combine(root, ".updates");
            if (!Directory.Exists(folder)) return;
            foreach (var session in Directory.GetDirectories(folder))
                try { CheckNoLinks(session); if (File.Exists(Path.Combine(session, "result.txt")) || Directory.GetCreationTimeUtc(session) < DateTime.UtcNow.AddDays(-2)) Directory.Delete(session, true); }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { }
        }
        public static void RemoveOldCopies(string root)
        {
            var folder = Path.Combine(root, "bridge");
            if (!Directory.Exists(folder)) return;
            foreach (var file in Directory.GetFiles(folder, "*.old-*"))
                try { File.Delete(file); } catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { /* Still running; removed next time. */ }
        }
        static void Replace(string source, string destination)
        {
            var temp = destination + ".update-" + Guid.NewGuid().ToString("N") + ".tmp";
            File.Copy(source, temp, false);
            try
            {
                for (var attempt = 0; ; attempt++)
                {
                    try { if (File.Exists(destination)) File.Replace(temp, destination, null); else File.Move(temp, destination); return; }
                    catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
                    {
                        if (attempt >= 39) throw;
                        if (attempt == 9 && File.Exists(destination) && MoveAside(destination)) continue;
                        Thread.Sleep(100);
                    }
                }
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }
    }
}
