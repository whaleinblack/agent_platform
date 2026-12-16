using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media.Imaging;
using AgentDesk.Core;

namespace AgentDesk
{
    // A file waiting in the message form. It uploads as soon as it is added.
    public sealed class UploadItem : Observable
    {
        double done; string error = "";
        public string Name { get; set; }
        public byte[] Content { get; set; }
        public string UploadId { get; set; } = "";
        public bool Removed { get; set; }
        public Task Job { get; set; }
        public string Size => Format.Size(Content.Length);
        public string Kind => AttachmentItem.Picture(Name) ? "image" : "file";
        public double Done { get => done; set => Set(ref done, value); }
        public string Error { get => error; set { Set(ref error, value); Set(ref failed, value != "", nameof(Failed)); } }
        bool failed;
        public bool Failed => failed;
        public string RemoveTip => I18n.T("去掉文件 {name}", "name", Name);
    }
    // A file of a message in the chat.
    public sealed class AttachmentItem : IEquatable<AttachmentItem>
    {
        public string Id { get; set; }
        public string Name { get; set; }
        public string Size { get; set; }
        public bool IsImage { get; set; }
        public string Tip => IsImage ? Name : I18n.T("下载 {name}", "name", Name);
        public static bool Picture(string name) => new[] { ".png", ".jpg", ".jpeg", ".gif", ".webp" }.Contains(Path.GetExtension(name).ToLowerInvariant());
        public bool Equals(AttachmentItem o) => o != null && Id == o.Id;
        public override bool Equals(object o) => Equals(o as AttachmentItem);
        public override int GetHashCode() => Id.GetHashCode();
    }

    // Files and pictures in the chat (same behaviour as public/app.js): the plus, dropping and pasting add them, at most
    // 10 MB each; the server keeps them for 30 days.
    public partial class MainWindow
    {
        const int MaxFile = 10 * 1024 * 1024, MaxFiles = 10;
        readonly Dictionary<string, ObservableCollection<UploadItem>> uploads = new Dictionary<string, ObservableCollection<UploadItem>>();
        ObservableCollection<UploadItem> Files(string projectId) => uploads.TryGetValue(projectId, out var items) ? items : uploads[projectId] = new ObservableCollection<UploadItem>();

        void InitializeFiles()
        {
            Controls.AttachmentImage.Load = id => Api.Download(id);
            // A picture makes the chat taller after it was scrolled to the end.
            ChatScroll.ScrollChanged += (s, e) => { if (e.ExtentHeightChange > 0 && e.VerticalChange == 0 && e.ViewportHeightChange == 0 && ChatScroll.VerticalOffset >= e.ExtentHeight - e.ExtentHeightChange - e.ViewportHeight - 4) ChatScroll.ScrollToEnd(); };
            foreach (var zone in new FrameworkElement[] { ChatCard, Composer })
            {
                zone.AllowDrop = true;
                zone.PreviewDragEnter += OnFilesOver;
                zone.PreviewDragOver += OnFilesOver;
                zone.PreviewDragLeave += (s, e) => DropHint.Visibility = Visibility.Collapsed;
                zone.PreviewDrop += OnFilesDropped;
            }
        }
        void ShowFiles() { if (selectedId != "") MessageFiles.ItemsSource = Files(selectedId); }
        bool CanAttach => Supports("attachments") && Api.Token != "" && selectedId != "" && Access()["edit"];

        void OnAttach(object sender, RoutedEventArgs e)
        {
            var dialog = new Microsoft.Win32.OpenFileDialog { Multiselect = true, Title = I18n.T("添加文件或图片（每个不超过 10 MB，也可以拖入或粘贴）") };
            if (dialog.ShowDialog(this) == true) AddFiles(dialog.FileNames);
        }
        void OnFilesOver(object sender, DragEventArgs e)
        {
            if (!e.Data.GetDataPresent(DataFormats.FileDrop)) return;
            e.Effects = CanAttach ? DragDropEffects.Copy : DragDropEffects.None;
            DropHint.Visibility = CanAttach ? Visibility.Visible : Visibility.Collapsed;
            e.Handled = true;
        }
        void OnFilesDropped(object sender, DragEventArgs e)
        {
            DropHint.Visibility = Visibility.Collapsed;
            if (!(e.Data.GetData(DataFormats.FileDrop) is string[] paths)) return;
            e.Handled = true;
            if (CanAttach) AddFiles(paths);
        }
        // Pasting a screenshot or copied files; text is left to the field.
        bool PasteFiles(KeyEventArgs e)
        {
            if (e.Key != Key.V || Keyboard.Modifiers != ModifierKeys.Control || !CanAttach) return false;
            try
            {
                if (Clipboard.ContainsFileDropList()) AddFiles(Clipboard.GetFileDropList().Cast<string>().ToArray());
                else if (!Clipboard.ContainsText() && Clipboard.GetImage() is BitmapSource picture)
                {
                    var encoder = new PngBitmapEncoder();
                    encoder.Frames.Add(BitmapFrame.Create(picture));
                    using var stream = new MemoryStream();
                    encoder.Save(stream);
                    AddFile(I18n.T("截图") + " " + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".png", stream.ToArray());
                }
                else return false;
            }
            catch (COMException) { return false; }
            e.Handled = true;
            return true;
        }

        void AddFiles(IEnumerable<string> paths)
        {
            foreach (var path in paths)
            {
                var name = Path.GetFileName(path);
                try
                {
                    if (Directory.Exists(path)) { Feedback(MessageFeedback, "不能添加文件夹，请先压缩成一个文件。", "error"); continue; }
                    if (new FileInfo(path).Length > MaxFile) { Feedback(MessageFeedback, I18n.T("{name} 超过 10 MB，没有添加。", "name", name), "error", raw: true); continue; }
                    using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                    using var memory = new MemoryStream();
                    stream.CopyTo(memory);
                    if (!AddFile(name, memory.ToArray())) break;
                }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { Feedback(MessageFeedback, error.Message, "error", raw: true); }
            }
            MessageText.Focus();
        }
        bool AddFile(string name, byte[] content)
        {
            var items = Files(selectedId);
            if (items.Count >= MaxFiles) { Feedback(MessageFeedback, "一条消息最多 10 个文件。", "error"); return false; }
            if (content.Length == 0) { Feedback(MessageFeedback, I18n.T("{name} 是空文件，没有添加。", "name", name), "error", raw: true); return true; }
            if (content.Length > MaxFile) { Feedback(MessageFeedback, I18n.T("{name} 超过 10 MB，没有添加。", "name", name), "error", raw: true); return true; }
            var item = new UploadItem { Name = name, Content = content };
            items.Add(item);
            item.Job = Upload(selectedId, item);
            return true;
        }
        async Task Upload(string projectId, UploadItem item)
        {
            item.Error = "";
            item.Done = 0;
            try { item.UploadId = await Api.Upload(projectId, item.Name, item.Content, done => item.Done = done, () => item.Removed); }
            catch (ApiError error) { item.Error = CleanError(error); }
        }
        void OnDropFile(object sender, RoutedEventArgs e)
        {
            if (!(((FrameworkElement)sender).DataContext is UploadItem item)) return;
            item.Removed = true;
            Files(selectedId).Remove(item);
            MessageText.Focus();
        }
        void OnRetryFile(object sender, RoutedEventArgs e) { if (((FrameworkElement)sender).DataContext is UploadItem item) item.Job = Upload(selectedId, item); }
        // Waits until everything is on the server; a file that failed stops the message.
        async Task<string[]> FinishUploads(List<UploadItem> files)
        {
            if (files.Any(file => !file.Job.IsCompleted)) Feedback(MessageFeedback, "等待文件上传…");
            await Task.WhenAll(files.Select(file => file.Job));
            if (files.Any(file => file.Error != "")) throw new ApiError("有文件上传失败，请重试或去掉它。", 0);
            return files.Where(file => !file.Removed).Select(file => file.UploadId).ToArray();
        }

        // ---------- files of messages ----------
        async void OnOpenAttachment(object sender, RoutedEventArgs e)
        {
            if (!(((FrameworkElement)sender).DataContext is AttachmentItem item)) return;
            try
            {
                string target;
                if (item.IsImage)
                {
                    var folder = Path.Combine(Path.GetTempPath(), "AgentDesk", item.Id);
                    Directory.CreateDirectory(folder);
                    target = Path.Combine(folder, item.Name);
                }
                else
                {
                    var dialog = new Microsoft.Win32.SaveFileDialog { FileName = item.Name, Filter = "*" + Path.GetExtension(item.Name) + "|*" + Path.GetExtension(item.Name) + "|*.*|*.*", OverwritePrompt = true };
                    if (dialog.ShowDialog(this) != true) return;
                    target = dialog.FileName;
                }
                var content = await Api.Download(item.Id);
                File.WriteAllBytes(target, content);
                MarkAsDownloaded(target);
                // Only pictures open by themselves; anything else is for the user to judge.
                if (item.IsImage) Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
                else Feedback(MessageFeedback, I18n.T("已保存到 {path}", "path", target), "success", raw: true);
            }
            catch (ApiError error) { Feedback(MessageFeedback, error.Code == "FILE_EXPIRED" ? I18n.T("文件已过期") : CleanError(error), "error", raw: true); }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.ComponentModel.Win32Exception) { Feedback(MessageFeedback, error.Message, "error", raw: true); }
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
        // The same mark browsers set, so that Windows checks a program that someone sent before it runs.
        static void MarkAsDownloaded(string path)
        {
            using var handle = CreateFile(path + ":Zone.Identifier", 0x40000000, 0, IntPtr.Zero, 2, 0, IntPtr.Zero);
            if (handle.IsInvalid) return;
            using var stream = new FileStream(handle, FileAccess.Write);
            var bytes = Encoding.ASCII.GetBytes("[ZoneTransfer]\r\nZoneId=3\r\n");
            stream.Write(bytes, 0, bytes.Length);
        }
    }
}
