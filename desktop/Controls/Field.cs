using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using AgentDesk.Core;

namespace AgentDesk.Controls
{
    // Placeholder text for TextBox templates (the web's placeholder attribute).
    public static class Field
    {
        public static readonly DependencyProperty PlaceholderProperty = DependencyProperty.RegisterAttached("Placeholder", typeof(string), typeof(Field), new FrameworkPropertyMetadata(""));
        public static string GetPlaceholder(DependencyObject element) => (string)element.GetValue(PlaceholderProperty);
        public static void SetPlaceholder(DependencyObject element, string value) => element.SetValue(PlaceholderProperty, value);
    }

    // Session states are a dot and coloured text without a frame; other labels are small tags. WPF draws a corner radius
    // larger than the element as an ellipse, so the radius stays below half the tag's height.
    public sealed class Badge : Border
    {
        public static readonly DependencyProperty ToneProperty = DependencyProperty.Register(nameof(Tone), typeof(string), typeof(Badge), new PropertyMetadata("", (d, e) => ((Badge)d).Paint()));
        public static readonly DependencyProperty TextProperty = DependencyProperty.Register(nameof(Text), typeof(string), typeof(Badge), new PropertyMetadata("", (d, e) => ((Badge)d).label.Text = (string)e.NewValue));
        readonly TextBlock label = new TextBlock { FontSize = 11, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center };
        readonly StatusDot dot = new StatusDot { Width = 6, Height = 6, Margin = new Thickness(0, 0, 6, 0) };

        public Badge()
        {
            CornerRadius = new CornerRadius(6);
            HorizontalAlignment = HorizontalAlignment.Left;
            VerticalAlignment = VerticalAlignment.Center;
            Child = new StackPanel { Orientation = Orientation.Horizontal, Children = { dot, label } };
            Loaded += (s, e) => Paint();
        }
        public string Tone { get => (string)GetValue(ToneProperty); set => SetValue(ToneProperty, value); }
        public string Text { get => (string)GetValue(TextProperty); set => SetValue(TextProperty, value); }

        void Paint()
        {
            var (fg, bg, line) = Tone switch
            {
                "working" => ("B.Mint", "B.MintSoft", "B.Mint.45"),
                "completed" or "confirmed" or "editable" or "active" => ("B.Mint", "B.MintSoft", "B.Mint.25"),
                "waiting" or "pending" => ("B.Warning", "B.WarningSoft", "B.Warning.45"),
                "idle" => ("B.Warning", "B.WarningSoft", "B.Warning.25"),
                "failed" or "timed_out" or "conflict" => ("B.Danger", "B.DangerSoft", "B.Danger.40"),
                "owner" => ("B.Orange", "B.OrangeSoft", "B.Orange.45"),
                "cancelled" => ("B.Muted", "", "B.LineStrong"),
                _ => ("B.Text2", "B.Surface3", "B.LineStrong")
            };
            label.SetResourceReference(TextBlock.ForegroundProperty, fg);
            var plain = Tone == "working" || Tone == "waiting" || Tone == "completed" || Tone == "idle" || Tone == "failed" || Tone == "timed_out" || Tone == "cancelled";
            BorderThickness = new Thickness(plain ? 0 : 1);
            Padding = plain ? new Thickness(0, 1, 0, 1) : new Thickness(7, 1, 7, 1);
            if (plain) bg = "";
            if (bg == "") Background = Brushes.Transparent; else SetResourceReference(BackgroundProperty, bg);
            SetResourceReference(BorderBrushProperty, line);
            dot.Visibility = Tone == "working" || Tone == "waiting" ? Visibility.Visible : Visibility.Collapsed;
            dot.Tone = Tone;
        }
    }
}
