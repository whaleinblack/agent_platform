using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using AgentDesk.Core;
using AgentDesk.Views;

namespace AgentDesk.Controls
{
    // One picture of the chat over the whole window, with the ones before and after it an arrow away. The wheel zooms,
    // dragging moves an enlarged picture, a double click changes between fitting and actual size.
    public sealed class PictureViewer : Grid
    {
        public sealed class Entry
        {
            public string Id, Name, Note;
        }
        public event Action Closed;
        public event Action<Entry> Save, OpenOutside;

        const int Kept = 6;
        readonly Func<string, Task<byte[]>> load;
        readonly Dictionary<string, Task<byte[]>> contents = new Dictionary<string, Task<byte[]>>();
        readonly Queue<string> order = new Queue<string>();
        readonly Grid stage = new Grid { Background = Brushes.Transparent, ClipToBounds = true };
        readonly Image picture = new Image { Stretch = Stretch.Uniform, StretchDirection = StretchDirection.DownOnly, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        readonly TextBlock name, note, count, status, told;
        readonly Border notice;
        readonly Button previous, next, save, outside;
        IReadOnlyList<Entry> entries = new Entry[0];
        int index = -1, shown;
        Point? held;

        public Entry Current => index >= 0 && index < entries.Count ? entries[index] : null;

        public PictureViewer(Func<string, Task<byte[]>> load)
        {
            this.load = load;
            // Dark in both themes: pictures are judged against a dark surround.
            Resources.MergedDictionaries.Add(new ResourceDictionary { Source = new Uri("pack://application:,,,/AgentDesk;component/Generated/Tokens.Dark.xaml") });
            Background = new SolidColorBrush(Color.FromRgb(0x08, 0x0A, 0x0F));
            Focusable = true;
            FocusVisualStyle = null;
            KeyboardNavigation.SetTabNavigation(this, KeyboardNavigationMode.Cycle);
            AutomationProperties.SetAutomationId(this, "PictureViewer");
            RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            RowDefinitions.Add(new RowDefinition());

            name = Line(14, "B.Text", "PictureName");
            name.FontWeight = FontWeights.SemiBold;
            note = Line(12, "B.Muted", "PictureNote");
            note.Margin = new Thickness(0, 3, 0, 0);
            count = Line(12, "B.Text2", "PictureCount");
            count.VerticalAlignment = VerticalAlignment.Center;
            count.Margin = new Thickness(16, 0, 12, 0);
            save = Command("download", "下载 {name}", "PictureSave", () => Save?.Invoke(Current));
            outside = Command("external-link", "用系统的图片程序打开", "PictureOutside", () => OpenOutside?.Invoke(Current));
            var close = Command("x", "关闭", "PictureClose", () => Closed?.Invoke());
            var bar = new DockPanel { Margin = new Thickness(20, 12, 14, 12) };
            foreach (var item in new UIElement[] { close, outside, save, count }) { DockPanel.SetDock(item, Dock.Right); bar.Children.Add(item); }
            bar.Children.Add(new StackPanel { Children = { name, note } });
            Children.Add(bar);

            RenderOptions.SetBitmapScalingMode(picture, BitmapScalingMode.HighQuality);
            AutomationProperties.SetAutomationId(picture, "Picture");
            status = Line(13, "B.Text2", "PictureStatus");
            status.HorizontalAlignment = HorizontalAlignment.Center;
            status.VerticalAlignment = VerticalAlignment.Center;
            previous = Arrow("chevron-left", "上一张", "PicturePrevious", HorizontalAlignment.Left, -1);
            next = Arrow("chevron-right", "下一张", "PictureNext", HorizontalAlignment.Right, 1);
            told = Line(12, "B.Text", "PictureNotice");
            notice = new Border { CornerRadius = new CornerRadius(8), Padding = new Thickness(14, 8, 14, 8), Margin = new Thickness(70, 0, 70, 20), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom, Child = told, Visibility = Visibility.Collapsed };
            notice.SetResourceReference(Border.BackgroundProperty, "B.Surface3");
            foreach (var item in new UIElement[] { picture, status, previous, next, notice }) stage.Children.Add(item);
            SetRow(stage, 1);
            Children.Add(stage);

            stage.MouseLeftButtonDown += OnPress;
            stage.MouseMove += OnDrag;
            stage.MouseLeftButtonUp += (s, e) => Release();
            stage.LostMouseCapture += (s, e) => Release();
            stage.MouseWheel += (s, e) => { Zoom(Math.Pow(1.2, e.Delta / 120.0), e.GetPosition(stage)); e.Handled = true; };
            stage.SizeChanged += (s, e) => Reset();
        }

        static TextBlock Line(double size, string brush, string id)
        {
            var line = Ui.Text("", size, brush, wrap: false);
            line.TextTrimming = TextTrimming.CharacterEllipsis;
            AutomationProperties.SetAutomationId(line, id);
            return line;
        }
        static Button Command(string icon, string tip, string id, Action run)
        {
            var button = Ui.IconButton(icon, tip, (s, e) => run());
            AutomationProperties.SetAutomationId(button, id);
            AutomationProperties.SetName(button, I18n.T(tip));
            return button;
        }
        Button Arrow(string icon, string tip, string id, HorizontalAlignment side, int by)
        {
            var button = Command(icon, tip, id, () => Step(by));
            button.Width = button.Height = 44;
            ((Icon)button.Content).Size = 26;
            button.SetResourceReference(Control.BackgroundProperty, "B.Surface");
            button.SetResourceReference(Control.ForegroundProperty, "B.Text");
            button.HorizontalAlignment = side;
            button.VerticalAlignment = VerticalAlignment.Center;
            button.Margin = new Thickness(14);
            // The arrow keys do the same; a focused arrow would vanish at the last picture and take the focus with it.
            button.Focusable = false;
            return button;
        }

        // ---------- which picture ----------
        public void Show(IReadOnlyList<Entry> all, string id)
        {
            entries = all;
            index = -1;
            Go(all.ToList().FindIndex(entry => entry.Id == id));
        }
        // New messages arrive while it is open: the same picture stays, its place among the others may change.
        public bool Refresh(IReadOnlyList<Entry> all)
        {
            var id = Current?.Id;
            var place = all.ToList().FindIndex(entry => entry.Id == id);
            if (place < 0) return false;
            entries = all;
            index = place;
            Describe();
            return true;
        }
        public void Step(int by) => Go(index + by);
        void Go(int target)
        {
            if (target < 0 || target >= entries.Count || target == index) return;
            index = target;
            notice.Visibility = Visibility.Collapsed;
            Describe();
            _ = Draw();
        }
        // What became of saving or opening this picture.
        public void Say(string text) { told.Text = text; notice.Visibility = Visibility.Visible; }
        void Describe()
        {
            name.Text = Current.Name;
            note.Text = Current.Note;
            count.Text = $"{index + 1} / {entries.Count}";
            previous.Visibility = index > 0 ? Visibility.Visible : Visibility.Hidden;
            next.Visibility = index < entries.Count - 1 ? Visibility.Visible : Visibility.Hidden;
            save.ToolTip = I18n.T("下载 {name}", "name", Current.Name);
            AutomationProperties.SetName(save, (string)save.ToolTip);
            AutomationProperties.SetName(picture, Current.Name);
        }

        // ---------- loading ----------
        public Task<byte[]> Content(string id)
        {
            if (contents.TryGetValue(id, out var known) && !known.IsFaulted && !known.IsCanceled) return known;
            if (!contents.ContainsKey(id)) order.Enqueue(id);
            while (order.Count > Kept) contents.Remove(order.Dequeue());
            return contents[id] = load(id);
        }
        async Task Draw()
        {
            var turn = ++shown;
            var id = Current.Id;
            status.Text = "";
            save.IsEnabled = outside.IsEnabled = true;
            _ = Wait(turn);
            try
            {
                var content = await Content(id);
                if (turn != shown) return;
                var source = await Task.Run(() => Pictures.Decode(content));
                if (turn != shown) return;
                shown++;
                picture.Source = source;
                Reset();
                status.Text = "";
                foreach (var near in new[] { index + 1, index - 1 }) if (near >= 0 && near < entries.Count) _ = Ahead(entries[near].Id);
            }
            catch (Exception error) when (Pictures.Unreadable(error))
            {
                if (turn != shown) return;
                shown++;
                picture.Source = null;
                // Without its content there is nothing to save; a format Windows cannot draw can still be saved.
                save.IsEnabled = outside.IsEnabled = !(error is ApiError);
                status.Text = Pictures.Explain(error);
            }
        }
        // The last picture stays until the next one is there, unless that takes long enough to look stuck.
        async Task Wait(int turn)
        {
            await Task.Delay(250);
            if (turn != shown) return;
            picture.Source = null;
            status.Text = I18n.T("正在载入…");
        }
        async Task Ahead(string id) { try { await Content(id); } catch (ApiError) { /* Said when that picture is opened. */ } }

        // ---------- zoom ----------
        Matrix View { get => picture.RenderTransform is MatrixTransform transform ? transform.Matrix : Matrix.Identity; set => picture.RenderTransform = new MatrixTransform(value); }
        public double Scale => View.M11;
        void Reset() { View = Matrix.Identity; picture.Cursor = null; }
        Vector Corner => new Vector((stage.ActualWidth - picture.ActualWidth) / 2, (stage.ActualHeight - picture.ActualHeight) / 2);
        void Zoom(double factor, Point at)
        {
            if (picture.Source == null || picture.ActualWidth < 1) return;
            var view = View;
            factor = Math.Max(1, Math.Min(Math.Max(8, Actual * 2), view.M11 * factor)) / view.M11;
            if (view.M11 * factor < 1.001) { Reset(); return; }
            var centre = at - Corner;
            view.ScaleAt(factor, factor, centre.X, centre.Y);
            Place(view);
        }
        // How much the fitted picture must grow to show one picture pixel per screen pixel.
        double Actual => ((BitmapSource)picture.Source).PixelWidth / VisualTreeHelper.GetDpi(this).DpiScaleX / picture.ActualWidth;
        void Place(Matrix view)
        {
            view.OffsetX = Keep(view.OffsetX, view.M11 * picture.ActualWidth, stage.ActualWidth, Corner.X);
            view.OffsetY = Keep(view.OffsetY, view.M22 * picture.ActualHeight, stage.ActualHeight, Corner.Y);
            View = view;
            picture.Cursor = view.M11 > 1.001 ? Cursors.SizeAll : null;
        }
        // Centred while it fits, otherwise without a gap at either side.
        static double Keep(double offset, double size, double room, double corner) => size <= room ? (room - size) / 2 - corner : Math.Max(room - size - corner, Math.Min(-corner, offset));

        void OnPress(object sender, MouseButtonEventArgs e)
        {
            e.Handled = true;
            if (e.OriginalSource == stage) { Closed?.Invoke(); return; }
            if (e.OriginalSource != picture) return;
            if (e.ClickCount == 2) { if (Scale > 1.001) Reset(); else Zoom(Math.Max(2, Actual), e.GetPosition(stage)); return; }
            if (Scale > 1.001 && stage.CaptureMouse()) held = e.GetPosition(stage);
        }
        void OnDrag(object sender, MouseEventArgs e)
        {
            if (!(held is Point from)) return;
            var at = e.GetPosition(stage);
            var view = View;
            view.Translate(at.X - from.X, at.Y - from.Y);
            held = at;
            Place(view);
        }
        void Release()
        {
            if (held == null) return;
            held = null;
            stage.ReleaseMouseCapture();
        }
    }

    // Reading the pictures people and agents send. Photographs are turned the way the camera was held, as browsers do.
    static class Pictures
    {
        const int Longest = 8192;
        public static ImageSource Decode(byte[] content, int maxWidth = 0)
        {
            using var stream = new MemoryStream(content);
            var frame = BitmapDecoder.Create(stream, BitmapCreateOptions.DelayCreation | BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.None).Frames[0];
            int width = frame.PixelWidth, height = frame.PixelHeight;
            var turn = Turn(frame);
            stream.Position = 0;
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.Rotation = turn;
            if (maxWidth > 0 && width > maxWidth) image.DecodePixelWidth = maxWidth;
            else if (Math.Max(width, height) > Longest) { if (width >= height) image.DecodePixelWidth = Longest; else image.DecodePixelHeight = Longest; }
            image.StreamSource = stream;
            image.EndInit();
            image.Freeze();
            return image;
        }
        static Rotation Turn(BitmapFrame frame)
        {
            try
            {
                switch ((frame.Metadata as BitmapMetadata)?.GetQuery("System.Photo.Orientation") as ushort?)
                {
                    case 3: return Rotation.Rotate180;
                    case 6: return Rotation.Rotate90;
                    case 8: return Rotation.Rotate270;
                }
            }
            catch (Exception error) when (Unreadable(error)) { /* Formats without such a note. */ }
            return Rotation.Rotate0;
        }
        public static bool Unreadable(Exception error) => error is ApiError || error is NotSupportedException || error is IOException || error is ArgumentException || error is FormatException || error is InvalidOperationException || error is COMException || error is OverflowException || error is OutOfMemoryException;
        public static string Explain(Exception error) => error is ApiError api && api.Code != "FILE_EXPIRED" ? I18n.T(api.Message) : I18n.T(error is ApiError ? "文件已过期" : "无法显示图片");
    }
}
