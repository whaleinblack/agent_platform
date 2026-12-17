using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AgentDesk.Core
{
    // Update check and install, following the Whale Soundboard updater: a public JSON manifest
    // {version, downloadUrl, notes, sha256}, downloads only from the official directory, SHA-256 verified,
    // staged in .updates\<session>, then applied by AgentDesk.Updater.exe after the app exits (with rollback).
    public sealed class UpdateManifest
    {
        public string Version, DownloadUrl, Notes, Sha256;
    }

    public static class UpdateClient
    {
        public const string OfficialSource = "https://chufa.wang/agents/downloads/version.json";
        const string OfficialFolder = "/agents/downloads/";
        // Checks with their own data folder may take updates from this computer instead; a normal start never does.
        static readonly Uri TestSource = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AGENTDESK_DATA")) && Uri.TryCreate(Environment.GetEnvironmentVariable("AGENTDESK_UPDATE_SOURCE") ?? "", UriKind.Absolute, out var test) && test.IsLoopback ? test : null;
        static bool Testing(Uri uri) => TestSource != null && uri.Authority == TestSource.Authority;

        public static Uri Https(string text)
        {
            if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || uri.Scheme != "https" && !Testing(uri) || uri.UserInfo.Length > 0) throw new InvalidDataException(I18n.T("更新地址必须是不含账号密码的 HTTPS 地址。"));
            return uri;
        }
        public static Uri OfficialDownload(string text)
        {
            var uri = Https(text);
            if (Testing(uri)) return uri;
            if (uri.Host != "chufa.wang" || uri.Port != 443 || !uri.AbsolutePath.StartsWith(OfficialFolder, StringComparison.Ordinal) || uri.Query.Length != 0 || uri.Fragment.Length != 0 || !uri.AbsolutePath.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException(I18n.T("更新包必须来自 Agent 协调台的正式下载目录。"));
            return uri;
        }
        public static Version ParseVersion(string text)
        {
            if (!System.Version.TryParse(text, out var v) || v.Major < 0) throw new InvalidDataException(I18n.T("版本号无效。"));
            return new Version(v.Major, Math.Max(0, v.Minor), Math.Max(0, v.Build), Math.Max(0, v.Revision));
        }
        public static UpdateManifest Parse(string json)
        {
            object data;
            try { data = Json.Parse(json); } catch (Exception error) { throw new InvalidDataException(I18n.T("更新源不是有效的 JSON 版本清单。"), error); }
            var manifest = new UpdateManifest { Version = J.Str(data, "version"), DownloadUrl = J.Str(data, "downloadUrl"), Notes = J.Str(data, "notes"), Sha256 = J.Str(data, "sha256") };
            ParseVersion(manifest.Version);
            Https(manifest.DownloadUrl);
            return manifest;
        }
        public static bool IsNewer(UpdateManifest manifest) => ParseVersion(manifest.Version) > ParseVersion(BuildInfo.Version);

        public static async Task<UpdateManifest> Check()
        {
            var url = TestSource ?? Https(OfficialSource);
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            using var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(20) };
            using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            response.EnsureSuccessStatusCode();
            using var stream = await response.Content.ReadAsStreamAsync();
            using var memory = new MemoryStream();
            var buffer = new byte[8192];
            int read;
            while ((read = await stream.ReadAsync(buffer, 0, buffer.Length, timeout.Token)) > 0)
            {
                if (memory.Length + read > 262144) throw new InvalidDataException(I18n.T("版本清单过大，已停止检查。"));
                memory.Write(buffer, 0, read);
            }
            return Parse(Encoding.UTF8.GetString(memory.ToArray()));
        }

        public static async Task<UpdatePlan> Download(UpdateManifest manifest, string root, Action<long, long> progress, CancellationToken cancellation)
        {
            OfficialDownload(manifest.DownloadUrl);
            if (!IsNewer(manifest)) throw new InvalidDataException(I18n.T("服务器没有可安装的新版本。"));
            if (!Regex.IsMatch(manifest.Sha256 ?? "", "\\A[0-9a-fA-F]{64}\\z")) throw new InvalidDataException(I18n.T("更新清单缺少有效的 SHA-256，已停止更新。"));
            var session = Path.Combine(Path.GetFullPath(root), ".updates", Guid.NewGuid().ToString("N"));
            UpdateFiles.CheckNoLinks(root);
            Directory.CreateDirectory(session);
            var zip = Path.Combine(session, "download.zip.part");
            await Fetch(OfficialDownload(manifest.DownloadUrl), zip, UpdateFiles.MaximumPackageBytes, TimeSpan.FromMinutes(10), progress, cancellation);
            string hash;
            using (var sha = SHA256.Create())
            using (var file = File.OpenRead(zip)) hash = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "");
            if (!string.Equals(hash, manifest.Sha256, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException(I18n.T("更新包校验失败，原程序未改动。"));
            return UpdateFiles.Prepare(zip, session, root, manifest.Version);
        }

        // Another file of the official download folder.
        public static Uri Official(string file) => OfficialDownload(new Uri(TestSource ?? new Uri(OfficialSource), file).AbsoluteUri);
        public static async Task Fetch(Uri source, string target, long maximum, TimeSpan limit, Action<long, long> progress, CancellationToken cancellation)
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation))
            using (var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = limit })
            {
                timeout.CancelAfter(limit);
                using var response = await client.GetAsync(source, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
                response.EnsureSuccessStatusCode();
                var length = response.Content.Headers.ContentLength ?? -1;
                if (length > maximum) throw new InvalidDataException(I18n.T("更新包过大。"));
                using var input = await response.Content.ReadAsStreamAsync();
                using var output = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None, 65536, true);
                var buffer = new byte[65536];
                long total = 0;
                int count;
                while ((count = await input.ReadAsync(buffer, 0, buffer.Length, timeout.Token)) > 0)
                {
                    total += count;
                    if (total > maximum) throw new InvalidDataException(I18n.T("更新包过大。"));
                    await output.WriteAsync(buffer, 0, count, timeout.Token);
                    progress?.Invoke(total, length);
                }
                if (length >= 0 && total != length) throw new InvalidDataException(I18n.T("下载不完整，请重试。"));
            }
            cancellation.ThrowIfCancellationRequested();
        }
    }
}
