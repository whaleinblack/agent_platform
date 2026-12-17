using System;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace AgentDesk
{
    // Sizes the user can change by dragging (same behaviour as public/layout.js): the project list, the side pane, the space
    // above the tabs and the message field, plus the size of the chat text. Kept in settings.json; a double click restores.
    public partial class MainWindow
    {
        const double DefaultFont = 13, StatsGap = 6, HeaderGap = 22;
        static Dictionary<string, double> Sizes => App.Settings.Layout;
        Point dragPoint;
        double dragSize;

        void InitializeLayout()
        {
            Header.SizeChanged += (s, e) => ApplyLayout();
            Stats.SizeChanged += (s, e) => ApplyLayout();
            MainScroll.SizeChanged += (s, e) => ApplyLayout();
            foreach (var handle in new[] { SidebarHandle, PaneHandle, AboveHandle, ChatHandle, ComposeHandle })
            {
                handle.DragStarted += (s, e) => { dragPoint = Mouse.GetPosition(this); dragSize = SizeNow((string)handle.Tag); };
                handle.DragDelta += (s, e) =>
                {
                    var moved = Mouse.GetPosition(this) - dragPoint;
                    if (moved.Length > 0) Resize((string)handle.Tag, dragSize + ((string)handle.Tag == "sidebar" ? moved.X : (string)handle.Tag == "pane" ? -moved.X : -moved.Y));
                };
                handle.DragCompleted += (s, e) => App.Settings.Save();
                handle.MouseDoubleClick += (s, e) => { Resize((string)handle.Tag, null); App.Settings.Save(); };
                handle.KeyDown += OnHandleKey;
            }
            ApplyLayout();
        }
        void OnHandleKey(object sender, KeyEventArgs e)
        {
            var part = (string)((FrameworkElement)sender).Tag;
            var across = part == "sidebar" || part == "pane";
            var step = e.Key == (across ? Key.Right : Key.Down) ? 16 : e.Key == (across ? Key.Left : Key.Up) ? -16 : 0;
            if (step == 0 && e.Key != Key.Home) return;
            e.Handled = true;
            Resize(part, step == 0 ? (double?)null : SizeNow(part) + (part == "sidebar" ? step : -step));
            App.Settings.Save();
        }
        static double Between(double value, double low, double high) => Math.Round(Math.Max(low, Math.Min(Math.Max(low, high), value)));
        double Stored(string part, double standard) => Sizes.TryGetValue(part, out var value) ? Fit(part, value) : standard;
        double SizeNow(string part) => part == "sidebar" ? SidebarColumn.ActualWidth : part == "pane" ? PaneColumn.ActualWidth : part == "compose" ? MessageText.ActualHeight : part == "font" ? Stored("font", DefaultFont) : Stored("above", 0);
        // The columns leave room for all tabs.
        double TabsWidth() { var width = 8.0; foreach (FrameworkElement button in Tabs.Children) width += button.ActualWidth + button.Margin.Left + button.Margin.Right; return width; }
        double Fit(string part, double value)
        {
            switch (part)
            {
                case "sidebar": return Between(value, 180, Math.Min(520, Shell.ActualWidth > 0 ? Shell.ActualWidth - 64 - TabsWidth() - 330 : 520));
                case "pane": return Between(value, 240, Math.Min(760, MainScroll.ActualWidth > 0 ? MainScroll.ActualWidth - 64 - 24 - TabsWidth() : 760));
                case "compose": return Between(value, 44, Math.Min(600, ChatCard.Height - 240));
                case "font": return Between(value, 11, 28);
                // How much of the overview and the header is given to the tabs below.
                default: return Between(value, 0, Stats.ActualHeight + Header.ActualHeight);
            }
        }
        void Resize(string part, double? value)
        {
            if (value is double size)
            {
                if (part == "above") foreach (var edge in new[] { 0, Stats.ActualHeight, Stats.ActualHeight + Header.ActualHeight }) if (Math.Abs(edge - size) < 14) { size = edge; break; }
                Sizes[part] = Fit(part, size);
            }
            else Sizes.Remove(part);
            ApplyLayout();
        }
        void ApplyLayout()
        {
            var end = ChatScroll.ScrollableHeight - ChatScroll.VerticalOffset < 2;
            SidebarColumn.Width = new GridLength(Stored("sidebar", 248));
            var chatting = tab == "messages";
            PaneGap.Width = new GridLength(chatting ? 0 : 24);
            PaneColumn.Width = new GridLength(chatting ? 0 : Stored("pane", 300));
            MessageText.MinHeight = MessageText.MaxHeight = chatting ? Stored("compose", 64) : 110;
            var font = Stored("font", DefaultFont);
            // Every write to the window's resources makes WPF look up the styles of the whole window again.
            if (!(Resources["Chat.Font"] is double size) || size != font)
            {
                Resources["Chat.Font"] = font;
                Resources["Chat.Line"] = Math.Round(font * 1.6);
                Resources["Chat.Name"] = font - 1;
                Resources["Chat.Small"] = font - 2;
                Resources["Chat.Quote"] = Math.Round((font - 2) * 2.8);
            }
            if (chatting) MessageText.SetResourceReference(FontSizeProperty, "Chat.Font"); else MessageText.ClearValue(FontSizeProperty);
            FontReset.Content = font.ToString(Core.I18n.Culture);
            // Both keep their natural size and are cut off from below, so that their height can still be measured.
            var above = Workspace.IsVisible ? Math.Min(Stored("above", 0), Stats.ActualHeight + Header.ActualHeight) : 0;
            var strip = Math.Min(above, Stats.ActualHeight);
            Cut(Stats, strip, new Thickness(0, 0, -12, StatsGap - strip));
            Cut(Header, above - strip, new Thickness(0, 0, 0, HeaderGap - (above - strip)));
            FitChat();
            if (end && chatting) Dispatcher.BeginInvoke(new Action(ChatScroll.ScrollToEnd), DispatcherPriority.ContextIdle);
        }
        static void Cut(FrameworkElement part, double amount, Thickness margin)
        {
            if (part.Margin != margin) part.Margin = margin;
            part.Clip = amount > 0 ? new RectangleGeometry(new Rect(-40, -40, part.ActualWidth + 80, Math.Max(0, part.ActualHeight + 40 - amount))) : null;
            part.Visibility = amount > 0 && amount >= part.ActualHeight ? Visibility.Hidden : Visibility.Visible;
        }

        void OnFontStep(object sender, RoutedEventArgs e) => StepFont(int.Parse((string)((FrameworkElement)sender).Tag));
        void StepFont(int step)
        {
            Resize("font", step == 0 ? (double?)null : Stored("font", DefaultFont) + step);
            App.Settings.Save();
        }
    }
}
