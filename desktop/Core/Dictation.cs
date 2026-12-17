using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using SherpaOnnx;

namespace AgentDesk.Core
{
    // Turns speech into text on this computer. The model hears whole phrases, so the phrase being spoken is recognised again
    // a few times a second and shown as provisional; a pause makes it final. Sound is kept in memory only, until then.
    sealed class Dictation
    {
        // The text of the current phrase, and whether it is final.
        public event Action<string, bool> Heard;
        public event Action<double> Level;
        // Over, with the reason if nobody asked for it.
        public event Action<string> Ended;

        static readonly TimeSpan Patience = TimeSpan.FromSeconds(60), Idle = TimeSpan.FromMinutes(2);
        static readonly object engineLock = new object();
        static OfflineRecognizer recognizer;
        static Timer unload;
        static bool loaded;

        readonly BlockingCollection<float[]> sound = new BlockingCollection<float[]>();
        readonly IReadOnlyList<string> names;
        readonly TaskCompletionSource<bool> done = new TaskCompletionSource<bool>();
        Microphone microphone;
        volatile string reason = "";
        volatile bool discard;

        // names: words that should come out spelled this way, such as the agents of the project.
        public Dictation(IEnumerable<string> names) { this.names = names.Where(name => Regex.IsMatch(name, "^[A-Za-z][A-Za-z0-9]{4,}$")).Distinct().ToList(); }

        public void Start()
        {
            // The microphone first: what is said while the model loads is not lost.
            microphone = new Microphone(Add, () => Stop(I18n.T("麦克风断开了。")));
            Task.Run(Work);
        }
        void Add(float[] samples) { try { sound.Add(samples); } catch (InvalidOperationException) { /* Ending. */ } }
        // Finishes what was already said.
        public Task Stop(string why = "")
        {
            if (!sound.IsAddingCompleted) { reason = why; sound.CompleteAdding(); }
            return done.Task;
        }
        public void Cancel() { discard = true; _ = Stop(); }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibraryEx(string path, IntPtr reserved, uint flags);
        static void Load()
        {
            if (loaded) return;
            // By full path and in this order: Windows has an older onnxruntime.dll of its own.
            foreach (var file in new[] { "onnxruntime.dll", "sherpa-onnx-c-api.dll" })
                if (LoadLibraryEx(Path.Combine(SpeechPack.Folder, file), IntPtr.Zero, 8) == IntPtr.Zero) throw new DllNotFoundException(file + " (" + Marshal.GetLastWin32Error() + ")");
            loaded = true;
        }
        static OfflineRecognizer Engine()
        {
            Load();
            if (recognizer != null) return recognizer;
            var config = new OfflineRecognizerConfig();
            config.ModelConfig.SenseVoice.Model = Path.Combine(SpeechPack.Folder, "model.int8.onnx");
            config.ModelConfig.SenseVoice.Language = "auto";
            config.ModelConfig.SenseVoice.UseInverseTextNormalization = 1;
            config.ModelConfig.Tokens = Path.Combine(SpeechPack.Folder, "tokens.txt");
            config.ModelConfig.NumThreads = Math.Max(1, Math.Min(4, Environment.ProcessorCount / 2));
            config.ModelConfig.Debug = 0;
            return recognizer = new OfflineRecognizer(config);
        }
        static VoiceActivityDetector Detector()
        {
            var config = new VadModelConfig();
            config.SileroVad.Model = Path.Combine(SpeechPack.Folder, "silero_vad.onnx");
            config.SileroVad.Threshold = .5f;
            config.SileroVad.MinSilenceDuration = .6f;
            config.SileroVad.MinSpeechDuration = .2f;
            config.SileroVad.MaxSpeechDuration = 20;
            config.SileroVad.WindowSize = 512;
            config.SampleRate = Microphone.Rate;
            config.Debug = 0;
            return new VoiceActivityDetector(config, 60);
        }

        void Work()
        {
            var failure = "";
            try
            {
                lock (engineLock)
                {
                    unload?.Dispose();
                    var engine = Engine();
                    using var detector = Detector();
                    Listen(engine, detector);
                }
            }
            catch (Exception error) { failure = I18n.T("语音识别出错：{error}", "error", error.Message); }
            finally
            {
                microphone.Dispose();
                // The model takes about 350 MB; it goes when nobody has dictated for a while.
                unload = new Timer(_ => { lock (engineLock) { recognizer?.Dispose(); recognizer = null; } }, null, Idle, Timeout.InfiniteTimeSpan);
                Ended?.Invoke(failure != "" ? failure : reason);
                done.TrySetResult(true);
            }
        }
        void Listen(OfflineRecognizer engine, VoiceActivityDetector detector)
        {
            const int Lead = Microphone.Rate * 45 / 100;
            var phrase = new List<float>();
            var lastWord = DateTime.UtcNow;
            var sinceShown = 0;
            var speaking = false;
            void Finish()
            {
                for (; !detector.IsEmpty(); detector.Pop())
                {
                    // The detector's own piece starts late and can miss the first word, so the kept sound is used.
                    if (!discard && phrase.Count > 0) Heard?.Invoke(Recognise(engine, phrase.ToArray()), true);
                    phrase.Clear();
                    speaking = false;
                }
            }
            foreach (var piece in sound.GetConsumingEnumerable())
            {
                if (discard) return;
                Level?.Invoke(Math.Sqrt(piece.Sum(x => (double)x * x) / Math.Max(1, piece.Length)));
                detector.AcceptWaveform(piece);
                phrase.AddRange(piece);
                Finish();
                if (detector.IsSpeechDetected()) { speaking = true; lastWord = DateTime.UtcNow; }
                // Before speech only the last moments are kept: the detector notices a word a little late,
                // and much silence before a phrase makes foreign words come out worse.
                else if (!speaking && phrase.Count > Lead) phrase.RemoveRange(0, phrase.Count - Lead);
                sinceShown += piece.Length;
                // Behind, for example while the model loaded: catch up first.
                if (speaking && sinceShown >= Microphone.Rate * 3 / 10 && sound.Count < 3)
                {
                    sinceShown = 0;
                    Heard?.Invoke(Recognise(engine, phrase.ToArray()).TrimEnd('。', '.', '，', ',', '、', '？', '?', '！', '!'), false);
                }
                if (DateTime.UtcNow - lastWord > Patience) _ = Stop(I18n.T("一分钟没有听到说话，已停止语音输入。"));
            }
            if (discard) return;
            detector.Flush();
            Finish();
        }
        string Recognise(OfflineRecognizer engine, float[] samples)
        {
            using var stream = engine.CreateStream();
            stream.AcceptWaveform(Microphone.Rate, samples);
            engine.Decode(stream);
            return Tidy(stream.Result.Text, names);
        }

        const string Han = @"[　-ヿ㐀-鿿豈-﫿＀-￯]";
        public static string Tidy(string text, IReadOnlyList<string> names)
        {
            text = (text ?? "").Trim();
            if (!text.Any(char.IsLetterOrDigit)) return "";
            // The model separates the words of every language; Chinese and Japanese are written without.
            text = Regex.Replace(text, "(?<=" + Han + @")\s+|\s+(?=" + Han + ")", "");
            return Regex.Replace(text, "[A-Za-z][A-Za-z0-9]{3,}", word =>
                names.FirstOrDefault(name => string.Equals(name, word.Value, StringComparison.OrdinalIgnoreCase)) ?? names.FirstOrDefault(name => Near(name.ToLowerInvariant(), word.Value.ToLowerInvariant())) ?? word.Value);
        }
        // One letter more, less or different.
        static bool Near(string a, string b)
        {
            if (Math.Abs(a.Length - b.Length) > 1) return false;
            var start = 0;
            while (start < a.Length && start < b.Length && a[start] == b[start]) start++;
            var end = 0;
            while (end < a.Length - start && end < b.Length - start && a[a.Length - 1 - end] == b[b.Length - 1 - end]) end++;
            return Math.Max(a.Length, b.Length) - start - end <= 1;
        }
    }
}
