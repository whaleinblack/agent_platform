using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace AgentDesk.Core
{
    // Supervises the local agent service (mcp.mjs serve): starts it, restarts it after a crash, reads its status and
    // stops it with the app. The service owns the platform connection, agent sessions, MCP and Git sync; stopping it
    // keeps agent sessions registered, so a quick restart or update resumes them.
    public sealed class BridgeHost : IDisposable
    {
        static readonly Version MinimumNode = new Version(22, 0);
        // Checks run every 2 seconds and wait up to 5 seconds each: three misses are about 15 to 20 seconds of silence.
        const int MissesBeforeRestart = 3;
        readonly HttpClient http = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(5) };
        readonly string platformUrl, dataFolder, deviceFolder, clientHome;
        readonly int port;
        readonly CancellationTokenSource stopping = new CancellationTokenSource();
        Process process;
        Task loop;
        volatile bool enabled;

        // isolatedFolder/isolatedPort keep checks away from the user's real service and credentials.
        public BridgeHost(string platformUrl, string isolatedFolder = null, int isolatedPort = 0)
        {
            this.platformUrl = platformUrl;
            port = isolatedPort;
            // Not AppData: Windows gives Store-packaged agent clients a private copy of it (same folder as lib/client.mjs).
            var local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".agent-platform");
            clientHome = isolatedFolder != null ? Path.Combine(isolatedFolder, "home") : null;
            dataFolder = isolatedFolder != null ? Path.Combine(isolatedFolder, "bridge") : Environment.GetEnvironmentVariable("AGENT_BRIDGE_DATA") is var data && !string.IsNullOrEmpty(data) ? data : Path.Combine(local, "bridge");
            deviceFolder = isolatedFolder != null ? Path.Combine(isolatedFolder, "devices") : null;
        }

        // off | starting | running | no-node | missing | failed
        public string State { get; private set; } = "off";
        public string Error { get; private set; } = "";
        public Dictionary<string, object> Status { get; private set; }
        public string NodePath { get; private set; } = "";
        public string ScriptPath { get; private set; } = "";
        public string DataFolder => dataFolder;
        public event Action Changed;

        public void Start()
        {
            enabled = true;
            if (loop == null) loop = Task.Run(Run);
        }
        public void Disable()
        {
            enabled = false;
            StopProcess(5000);
            Set("off");
        }

        void Set(string state, string error = "", Dictionary<string, object> status = null)
        {
            State = state;
            Error = error;
            Status = status;
            Changed?.Invoke();
        }

        async Task Run()
        {
            var failures = 0;
            var misses = 0;
            while (!stopping.IsCancellationRequested)
            {
                var delay = 2000;
                if (enabled)
                {
                    var status = await ReadStatus().ConfigureAwait(false);
                    var exited = process != null && process.HasExited;
                    if (!enabled) { }
                    else if (status != null) { failures = misses = 0; Set("running", "", status); }
                    else if (process != null && !exited && DateTime.Now - process.StartTime < TimeSpan.FromSeconds(20)) { Set("starting"); delay = 400; }
                    // A running service may miss a check while the computer is busy (updates, heavy disk work): only a
                    // service that stays silent for several checks in a row is replaced.
                    else if (process != null && !exited && ++misses < MissesBeforeRestart) { }
                    else
                    {
                        // Gone or not answering: replace it, then back off if it keeps failing.
                        if (process != null && failures == 0) Report((exited ? "本地服务已退出（退出码 " + ExitCode(process) + "），正在重启。" : "本地服务连续 " + misses + " 次没有响应，已结束并重启。") + RecentLog());
                        misses = 0;
                        StopProcess(2000);
                        if (failures > 0) await Pause(Math.Min(30000, 1000 << Math.Min(failures, 5))).ConfigureAwait(false);
                        failures++;
                        if (enabled && !stopping.IsCancellationRequested && Launch()) delay = 400;
                    }
                }
                await Pause(delay).ConfigureAwait(false);
            }
        }
        async Task Pause(int milliseconds)
        {
            try { await Task.Delay(milliseconds, stopping.Token).ConfigureAwait(false); } catch (OperationCanceledException) { }
        }

        static string FindScript()
        {
            var folder = AppDomain.CurrentDomain.BaseDirectory;
            var packaged = Path.Combine(folder, "bridge", "mcp.mjs");
            if (File.Exists(packaged)) return packaged;
            // A development build runs from desktop\bin\Release inside the repository.
            for (var parent = new DirectoryInfo(folder).Parent; parent != null; parent = parent.Parent)
                if (File.Exists(Path.Combine(parent.FullName, "mcp.mjs")) && File.Exists(Path.Combine(parent.FullName, "lib", "local-service.mjs"))) return Path.Combine(parent.FullName, "mcp.mjs");
            return "";
        }
        static string FindNode(string script)
        {
            var candidates = new List<string> { Path.Combine(Path.GetDirectoryName(script), "node.exe") };
            candidates.AddRange((Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator).Where(part => part.Trim() != "" && part.IndexOfAny(Path.GetInvalidPathChars()) < 0).Select(part => Path.Combine(part.Trim(), "node.exe")));
            candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"));
            return candidates.FirstOrDefault(file => File.Exists(file) && Path.IsPathRooted(file) && Version.TryParse(FileVersionInfo.GetVersionInfo(file).ProductVersion ?? "", out var version) && version >= MinimumNode) ?? "";
        }

        bool Launch()
        {
            ScriptPath = FindScript();
            if (ScriptPath == "") { Set("missing"); return false; }
            NodePath = FindNode(ScriptPath);
            if (NodePath == "") { Set("no-node"); return false; }
            try
            {
                var info = new ProcessStartInfo(NodePath, $"\"{ScriptPath}\" serve --with-parent")
                {
                    UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(ScriptPath),
                    RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8
                };
                info.EnvironmentVariables["AGENT_BRIDGE_DATA"] = dataFolder;
                info.EnvironmentVariables["AGENT_BRIDGE_BASE"] = platformUrl;
                if (port > 0) info.EnvironmentVariables["AGENT_BRIDGE_PORT"] = port.ToString();
                if (deviceFolder != null) info.EnvironmentVariables["AGENT_COORD_DEVICE_DATA"] = deviceFolder;
                if (clientHome != null) info.EnvironmentVariables["AGENT_CLIENT_HOME"] = clientHome;
                var started = new Process { StartInfo = info };
                started.OutputDataReceived += (s, e) => { };
                started.ErrorDataReceived += (s, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) { lastLog = e.Data; lastLogAt = DateTime.UtcNow; AppendLog(e.Data); } };
                lastLog = "";
                started.Start();
                started.BeginOutputReadLine();
                started.BeginErrorReadLine();
                process = started;
                Set("starting");
                return true;
            }
            catch (Exception error) when (error is System.ComponentModel.Win32Exception || error is IOException || error is InvalidOperationException) { Set("failed", error.Message); return false; }
        }
        // Left for the service to send to the agent the user chose for problem reports (lib/reporter.mjs); it drops them otherwise.
        public void Report(string text)
        {
            try
            {
                var folder = Path.Combine(dataFolder, "reports");
                Directory.CreateDirectory(folder);
                if (Directory.GetFiles(folder).Length < 20) File.WriteAllText(Path.Combine(folder, Guid.NewGuid().ToString("N") + ".json"), Json.Write(new Dictionary<string, object> { ["version"] = BuildInfo.Version, ["text"] = text }), new UTF8Encoding(false));
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { /* Reporting must not cause further problems. */ }
        }
        string lastLog = "";
        DateTime lastLogAt;
        // Only a line from the last minutes says something about this problem; an old one would mislead.
        string RecentLog() => lastLog != "" && DateTime.UtcNow - lastLogAt < TimeSpan.FromMinutes(10) ? "\n最后一条日志（" + Math.Max(1, (int)(DateTime.UtcNow - lastLogAt).TotalMinutes) + " 分钟内）：" + lastLog : "";
        static string ExitCode(Process exited)
        {
            try { return exited.ExitCode.ToString(); }
            catch (InvalidOperationException) { return "?"; }
        }
        readonly object logLock = new object();
        void AppendLog(string line)
        {
            try
            {
                lock (logLock)
                {
                    Directory.CreateDirectory(dataFolder);
                    var file = Path.Combine(dataFolder, "service.log");
                    if (File.Exists(file) && new FileInfo(file).Length > 1024 * 1024) { File.Copy(file, file + ".1", true); File.Delete(file); }
                    File.AppendAllText(file, line + Environment.NewLine, Encoding.UTF8);
                }
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { /* Logging must not stop the service. */ }
        }

        // The service writes its port and the user-only token to these files.
        async Task<(int status, Dictionary<string, object> data)> Call(string path, string method = "GET", object body = null)
        {
            var config = Json.Parse(File.ReadAllText(Path.Combine(dataFolder, "bridge.json"), Encoding.UTF8));
            var runtime = Json.Parse(File.ReadAllText(Path.Combine(dataFolder, "runtime.json"), Encoding.UTF8));
            using var request = new HttpRequestMessage(new HttpMethod(method), "http://127.0.0.1:" + J.Str(runtime, "port") + path);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", J.Str(config, "token"));
            if (method != "GET") request.Content = new StringContent(Json.Write(body ?? new Dictionary<string, object>()), Encoding.UTF8, "application/json");
            using var response = await http.SendAsync(request, stopping.Token).ConfigureAwait(false);
            return ((int)response.StatusCode, Json.Parse(await response.Content.ReadAsStringAsync().ConfigureAwait(false)) as Dictionary<string, object>);
        }
        async Task<Dictionary<string, object>> ReadStatus()
        {
            try { var (status, data) = await Call("/status").ConfigureAwait(false); return status == 200 && J.Bool(data, "running") ? data : null; }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is HttpRequestException || error is OperationCanceledException || error is ArgumentException || error is FormatException || error is InvalidOperationException) { return null; }
        }
        public async Task<Dictionary<string, object>> Send(string path, object body = null)
        {
            try
            {
                var (status, data) = await Call(path, "POST", body).ConfigureAwait(false);
                if (status >= 200 && status < 300) return data;
                throw new ApiError(J.Str(data, "error"), status);
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is HttpRequestException || error is OperationCanceledException || error is ArgumentException) { throw new ApiError("本地服务没有响应，请稍后重试。", 0); }
        }

        void StopProcess(int wait)
        {
            var current = process;
            process = null;
            if (current == null) return;
            try
            {
                if (!current.HasExited)
                {
                    current.StandardInput.Close();
                    if (!current.WaitForExit(wait)) current.Kill();
                }
            }
            catch (Exception error) when (error is InvalidOperationException || error is IOException || error is System.ComponentModel.Win32Exception) { /* Already gone. */ }
            finally { current.Dispose(); }
        }
        public void Dispose()
        {
            enabled = false;
            stopping.Cancel();
            StopProcess(5000);
        }
    }
}
