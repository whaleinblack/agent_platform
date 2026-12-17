using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Input;
using AgentDesk.Controls;
using AgentDesk.Core;

namespace AgentDesk
{
    // Pictures of the chat open inside the window (same behaviour as public/app.js): the arrows go through all pictures
    // of the project in the order they were sent.
    public partial class MainWindow
    {
        string pictureProject = "";
        IInputElement beforePicture;
        PictureViewer Viewer => PictureLayer.Content as PictureViewer;

        // WPF draws no WebP without an extension from the Store, so those stay files to save.
        static bool IsPicture(Dictionary<string, object> file) => J.Str(file, "type").StartsWith("image/", StringComparison.Ordinal) && J.Str(file, "type") != "image/webp";

        List<PictureViewer.Entry> Pictures() => Newest(J.Objs(Snapshot(), "messages")).Reverse()
            .SelectMany(m => J.Objs(m, "attachments").Where(IsPicture).Select(file => new PictureViewer.Entry
            {
                Id = J.Str(file, "id"), Name = J.Str(file, "name"),
                Note = Identities.SenderOf(Snapshot(), m, MyAuthor()).Name + " · " + Format.Date(J.Time(m, "createdAt")) + " · " + Format.Size((long)(J.Num(file, "size") ?? 0))
            }))
            .GroupBy(entry => entry.Id).Select(same => same.First()).ToList();

        void OpenPicture(string id)
        {
            var all = Pictures();
            if (all.All(entry => entry.Id != id)) return;
            var viewer = new PictureViewer(file => Api.Download(file));
            viewer.Closed += ClosePicture;
            viewer.Save += entry => _ = SaveFile(entry.Name, () => viewer.Content(entry.Id));
            viewer.OpenOutside += entry => OpenOutside(viewer, entry);
            pictureProject = selectedId;
            beforePicture = Keyboard.FocusedElement;
            PictureLayer.Content = viewer;
            PictureLayer.Visibility = Visibility.Visible;
            viewer.Show(all, id);
            Dispatcher.BeginInvoke(new Action(() => viewer.Focus()), System.Windows.Threading.DispatcherPriority.Input);
        }
        void RefreshPicture() { if (Viewer is PictureViewer viewer && (pictureProject != selectedId || !viewer.Refresh(Pictures()))) ClosePicture(); }
        void ClosePicture()
        {
            if (Viewer == null) return;
            PictureLayer.Content = null;
            PictureLayer.Visibility = Visibility.Collapsed;
            beforePicture?.Focus();
            beforePicture = null;
        }
        bool PictureKey(KeyEventArgs e)
        {
            if (!(Viewer is PictureViewer viewer) || Keyboard.Modifiers != ModifierKeys.None) return false;
            if (e.Key == Key.Escape) ClosePicture();
            else if (e.Key == Key.Left) viewer.Step(-1);
            else if (e.Key == Key.Right) viewer.Step(1);
            else return false;
            return e.Handled = true;
        }
        // For what the window does not do, such as playing an animation or printing.
        async void OpenOutside(PictureViewer viewer, PictureViewer.Entry entry)
        {
            try
            {
                var target = Path.Combine(Path.GetTempPath(), "AgentDesk", entry.Id, entry.Name);
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                if (await Store(target, () => viewer.Content(entry.Id))) Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.ComponentModel.Win32Exception) { Tell(error.Message, "error"); }
        }
    }
}
