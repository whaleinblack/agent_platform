using System;
using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace AgentDesk.Controls
{
    // A vertical list of rows with wrapping text. When the width changes, only the rows in or near the visible part are laid
    // out at once, so that dragging stays smooth however long the list is. The other rows keep their last size and follow in
    // short steps while the window is idle, without moving what is being read.
    public sealed class RowsPanel : Panel
    {
        const double Near = 300;
        const int Step = 10;
        // The width a row was last laid out for.
        static readonly DependencyProperty LaidWidthProperty = DependencyProperty.RegisterAttached("LaidWidth", typeof(double), typeof(RowsPanel), new PropertyMetadata(double.NaN));
        readonly DispatcherTimer timer = new DispatcherTimer(DispatcherPriority.Background);
        ScrollViewer scroller;
        double width, shift;
        bool late, following;

        public RowsPanel()
        {
            timer.Tick += (s, e) => Follow();
            Unloaded += (s, e) => { timer.Stop(); scroller = null; };
            Loaded += (s, e) => Wait(150);
            IsVisibleChanged += (s, e) => Wait(150);
        }
        // For tests: whether rows still have the size of an earlier width.
        public bool IsLate => late;

        void Wait(int milliseconds)
        {
            timer.Stop();
            if (!late || !IsVisible) return;
            timer.Interval = TimeSpan.FromMilliseconds(milliseconds);
            timer.Start();
        }
        void Follow()
        {
            timer.Stop();
            if (!late || !IsVisible) return;
            var offset = scroller?.VerticalOffset ?? 0;
            following = true;
            try { InvalidateMeasure(); UpdateLayout(); }
            finally { following = false; }
            if (shift != 0 && scroller != null) { scroller.ScrollToVerticalOffset(offset + shift); scroller.UpdateLayout(); }
            Wait(1);
        }
        // The visible part in this panel's coordinates; nothing before the first layout.
        (double top, double bottom)? View()
        {
            if (RenderSize.Height <= 0) return null;
            if (scroller == null)
                for (DependencyObject parent = VisualTreeHelper.GetParent(this); parent != null && scroller == null; parent = VisualTreeHelper.GetParent(parent)) scroller = parent as ScrollViewer;
            if (scroller == null || !scroller.IsAncestorOf(this)) return null;
            var top = -TransformToAncestor(scroller).Transform(new Point()).Y;
            return (top, top + scroller.ActualHeight);
        }

        protected override Size MeasureOverride(Size available)
        {
            var view = double.IsInfinity(available.Width) ? null : View();
            var watch = following ? Stopwatch.StartNew() : null;
            double widest = 0, height = 0;
            width = available.Width;
            shift = 0;
            late = false;
            foreach (UIElement row in InternalChildren)
            {
                var laid = (double)row.GetValue(LaidWidthProperty);
                var before = row.DesiredSize.Height;
                var above = false;
                if (laid != width && !double.IsNaN(laid) && before > 0 && view is (double top, double bottom))
                {
                    var start = VisualTreeHelper.GetOffset(row).Y;
                    above = start + before <= top;
                    if ((start + before < top - Near || start > bottom + Near) && (watch == null || watch.ElapsedMilliseconds >= Step))
                    {
                        late = true;
                        widest = Math.Max(widest, Math.Min(width, row.DesiredSize.Width));
                        height += before;
                        continue;
                    }
                }
                row.Measure(new Size(width, double.PositiveInfinity));
                row.SetValue(LaidWidthProperty, width);
                if (above) shift += row.DesiredSize.Height - before;
                widest = Math.Max(widest, row.DesiredSize.Width);
                height += row.DesiredSize.Height;
            }
            if (!following) Wait(150);
            return new Size(widest, height);
        }
        protected override Size ArrangeOverride(Size final)
        {
            var y = 0.0;
            foreach (UIElement row in InternalChildren)
            {
                var kept = (double)row.GetValue(LaidWidthProperty) != width && row.RenderSize.Width > 0;
                row.Arrange(new Rect(0, y, kept ? row.RenderSize.Width : final.Width, row.DesiredSize.Height));
                y += row.DesiredSize.Height;
            }
            return final;
        }
    }
}
