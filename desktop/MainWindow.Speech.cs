using System;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;
using AgentDesk.Core;
using AgentDesk.Views;

namespace AgentDesk
{
    // Dictating a message: the microphone button starts and ends it; the words appear at the caret while they are spoken.
    // Nothing is sent by itself, and the sound never leaves this computer.
    public partial class MainWindow
    {
        Dictation dictation;
        int spokenAt, spokenLength;

        void OnSpeech(object sender, RoutedEventArgs e)
        {
            if (dictation != null) { _ = EndSpeech(); return; }
            if (!SpeechPack.Supported) { Feedback(MessageFeedback, "这台电脑的处理器不支持语音输入。", "error"); return; }
            if (SpeechPack.Installed) StartSpeech(); else OfferSpeech();
        }
        void StartSpeech()
        {
            var known = new[] { "Claude", "Codex", "Gemini", "GitHub", "DeepSeek", "ChatGPT", "AgentDesk", "WebView2" };
            var speech = new Dictation(known.Concat(J.Objs(Snapshot(), "agents").SelectMany(agent => Regex.Split(Person(J.Str(agent, "agentId")).Name, "[^A-Za-z0-9]+"))));
            speech.Heard += (text, final) => Dispatcher.BeginInvoke(new Action(() => { if (dictation == speech) ShowSpoken(text, final); }));
            speech.Level += level => Dispatcher.BeginInvoke(new Action(() => { if (dictation == speech) SpeechIcon.Opacity = Math.Min(1, .55 + level * 6); }));
            speech.Ended += reason => Dispatcher.BeginInvoke(new Action(() => SpeechEnded(speech, reason)));
            try { speech.Start(); }
            catch (IOException error) { Feedback(MessageFeedback, error.Message, "error", raw: true); return; }
            dictation = speech;
            MessageText.SelectedText = "";
            spokenAt = MessageText.CaretIndex;
            spokenLength = 0;
            MessageText.IsReadOnly = true;
            MessageText.IsReadOnlyCaretVisible = true;
            MessageText.Focus();
            RenderSpeech();
            Feedback(MessageFeedback, "正在听。说完再点一次麦克风，或按 Enter 结束。");
        }
        void ShowSpoken(string text, bool final)
        {
            // Between two English phrases goes a space; Chinese and Japanese need none.
            var before = spokenAt > 0 ? MessageText.Text[spokenAt - 1] : ' ';
            if (text != "" && before < 0x2000 && !char.IsWhiteSpace(before) && text[0] < 0x2000) text = " " + text;
            MessageText.Select(spokenAt, spokenLength);
            MessageText.SelectedText = text;
            spokenLength = text.Length;
            if (final) { spokenAt += spokenLength; spokenLength = 0; }
            MessageText.Select(spokenAt + spokenLength, 0);
        }
        // Waits for the last words, which were handed to this thread before the end was.
        async Task EndSpeech()
        {
            if (dictation == null) return;
            Feedback(MessageFeedback, "正在识别最后一句…");
            await dictation.Stop();
            await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.Background);
        }
        void SpeechEnded(Dictation speech, string reason)
        {
            if (dictation != speech) return;
            if (spokenLength > 0) ShowSpoken("", true);
            dictation = null;
            MessageText.IsReadOnly = false;
            Feedback(MessageFeedback, reason, reason == "" ? "" : "error", raw: true);
            RenderSpeech();
        }
        // The form now belongs to another project, or the window is gone: the microphone closes at once.
        void DropSpeech()
        {
            if (!(dictation is Dictation speech)) return;
            speech.Cancel();
            SpeechEnded(speech, "");
        }
        bool SpeechKey(KeyEventArgs e)
        {
            if (dictation == null || e.Key != Key.Enter && e.Key != Key.Escape) return false;
            _ = EndSpeech();
            return e.Handled = true;
        }
        void RenderSpeech()
        {
            SpeechIcon.Opacity = 1;
            if (dictation != null)
            {
                SpeechIcon.SetResourceReference(Controls.Icon.ForegroundProperty, "B.Orange");
                SpeechButton.SetResourceReference(BackgroundProperty, "B.OrangeSoft");
            }
            else
            {
                SpeechIcon.ClearValue(Controls.Icon.ForegroundProperty);
                SpeechButton.ClearValue(BackgroundProperty);
            }
            var label = I18n.T(dictation != null ? "结束语音输入" : "语音输入（中文、英文、日语，在本机识别）");
            SpeechButton.ToolTip = label;
            AutomationProperties.SetName(SpeechButton, label);
        }

        void OfferSpeech()
        {
            var cancel = new CancellationTokenSource();
            var busy = false;
            var feedback = Ui.Feedback();
            var progress = new ProgressBar { Height = 4, Maximum = 100, Margin = new Thickness(0, 14, 0, 0), Visibility = Visibility.Collapsed, BorderThickness = new Thickness(0) };
            progress.SetResourceReference(BackgroundProperty, "B.Surface3");
            progress.SetResourceReference(ForegroundProperty, "B.Mint");
            var body = new StackPanel
            {
                Children =
                {
                    Ui.Text(I18n.T("第一次使用需要下载语音识别模型（{size}，只下载一次）。支持中文、英文和日语，可以混着说。", "size", SpeechPack.Size), 13, "B.Text2"),
                    Ui.Text(I18n.T("识别完全在这台电脑上进行，声音不会上传，也不会保存。文字先放进输入框，由你检查后再发送。"), 13, "B.Text2", margin: new Thickness(0, 10, 0, 0)),
                    progress, feedback
                }
            };
            var download = Ui.Button("PrimaryButton", "下载并启用", "download");
            AutomationProperties.SetAutomationId(download, "SpeechDownload");
            download.Click += async (s, e) =>
            {
                if (busy) return;
                busy = true;
                download.IsEnabled = false;
                progress.Visibility = Visibility.Visible;
                var report = new Progress<(long done, long total)>(p =>
                {
                    if (!busy) return;
                    progress.Value = p.done * 100.0 / SpeechPack.Bytes;
                    Feedback(feedback, I18n.T("正在下载… {percent}%", "percent", (int)progress.Value), raw: true);
                });
                try
                {
                    await SpeechPack.Install((done, total) => ((IProgress<(long, long)>)report).Report((done, total)), cancel.Token);
                    busy = false;
                    CloseDialog(true);
                    Feedback(MessageFeedback, "语音输入已就绪，点麦克风开始说话。", "success");
                    MessageText.Focus();
                }
                catch (Exception error) when (error is HttpRequestException || error is IOException || error is InvalidDataException || error is UnauthorizedAccessException || error is OperationCanceledException)
                {
                    busy = false;
                    if (cancel.IsCancellationRequested) return;
                    download.IsEnabled = true;
                    progress.Visibility = Visibility.Collapsed;
                    Feedback(feedback, I18n.T("下载没有完成：{error}", "error", error.Message), "error", raw: true);
                }
            };
            ShowDialog(DialogCard("语音输入", null, body, new[] { Ui.Button("SecondaryButton", "取消", click: (s, e) => CloseDialog()), download }), () => { cancel.Cancel(); return true; }, download);
        }
    }
}
