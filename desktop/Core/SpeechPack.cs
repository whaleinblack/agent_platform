using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace AgentDesk.Core
{
    // The speech engine and its model (Chinese, English, Japanese; also Korean and Cantonese), fetched once when the user
    // first asks for it. Built by Package-Speech.ps1; the hash is part of this program, so nothing else is ever loaded.
    static class SpeechPack
    {
        public const string FileName = "AgentDesk-Speech-1.zip";
        public const string Sha256 = "96E6E9A73CE77438D308CBB90F557DCD1C172D75E341A434F08C336444A5A0A6";
        public const long Bytes = 169607737;
        static readonly string[] Parts = { "onnxruntime.dll", "sherpa-onnx-c-api.dll", "model.int8.onnx", "silero_vad.onnx", "tokens.txt", "LICENSES.txt" };

        public static string Folder => Path.Combine(AppFolders.Local, "Speech", "1");
        static string Ready => Path.Combine(Folder, "ready.txt");
        public static bool Supported => RuntimeInformation.ProcessArchitecture == Architecture.X64;
        public static bool Installed => File.Exists(Ready) && Parts.All(part => File.Exists(Path.Combine(Folder, part)));
        public static string Size => Math.Round(Bytes / 1e6) + " MB";

        public static async Task Install(Action<long, long> progress, CancellationToken cancellation)
        {
            Directory.CreateDirectory(Folder);
            var zip = Path.Combine(Folder, "download.part");
            try
            {
                await UpdateClient.Fetch(UpdateClient.Official(FileName), zip, Bytes, TimeSpan.FromHours(1), progress, cancellation);
                await Task.Run(() => Unpack(zip), cancellation);
            }
            finally { try { File.Delete(zip); } catch (IOException) { /* Replaced by the next download. */ } }
        }
        static void Unpack(string zip)
        {
            using (var sha = SHA256.Create())
            using (var content = File.OpenRead(zip))
                if (!string.Equals(BitConverter.ToString(sha.ComputeHash(content)).Replace("-", ""), Sha256, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException(I18n.T("下载的语音识别文件校验失败，请重试。"));
            using var archive = ZipFile.OpenRead(zip);
            foreach (var part in Parts) (archive.GetEntry(part) ?? throw new InvalidDataException(part)).ExtractToFile(Path.Combine(Folder, part), true);
            File.WriteAllText(Ready, Sha256);
        }
        // Parts that this program has loaded go with the next try.
        public static void Remove()
        {
            File.Delete(Ready);
            foreach (var file in Directory.GetFiles(Folder))
                try { File.Delete(file); } catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { }
        }
    }

    static class AppFolders
    {
        // Large files that can be fetched again; settings are in Settings.Folder.
        public static string Local => !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AGENTDESK_DATA")) ? Settings.Folder : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AgentDesk");
    }
}
