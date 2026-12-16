using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Effects;
using AgentDesk.Controls;
using AgentDesk.Core;

namespace AgentDesk.Views
{
    // Small builders for code-made views, so dialogs and detail panels share the same look as the XAML.
    public static class Ui
    {
        public static TextBlock Text(string text, double size = 12, string brush = "B.Text", FontWeight? weight = null, Thickness? margin = null, bool wrap = true, bool mono = false)
        {
            var block = new TextBlock { Text = text, FontSize = size, FontWeight = weight ?? FontWeights.Normal, Margin = margin ?? new Thickness(0), TextWrapping = wrap ? TextWrapping.Wrap : TextWrapping.NoWrap };
            block.SetResourceReference(TextBlock.ForegroundProperty, brush);
            if (mono) block.SetResourceReference(TextBlock.FontFamilyProperty, "Mono");
            return block;
        }
        public static TextBlock Label(string key) => Text(I18n.T(key), 12, "B.Text2", FontWeights.SemiBold, new Thickness(0, 15, 0, 7));
        public static StackPanel LabelWithNote(string key, string note)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 15, 0, 7) };
            row.Children.Add(Text(I18n.T(key), 12, "B.Text2", FontWeights.SemiBold));
            row.Children.Add(Text(I18n.T(note), 11, "B.Muted", margin: new Thickness(4, 1, 0, 0)));
            return row;
        }
        public static TextBox Field(string placeholder = "", string value = "", int maxLength = 0, bool area = false, double minHeight = 0)
        {
            var box = new TextBox { Text = value };
            box.SetResourceReference(FrameworkElement.StyleProperty, area ? "Area" : "Field");
            if (maxLength > 0) box.MaxLength = maxLength;
            if (minHeight > 0) box.MinHeight = minHeight;
            Controls.Field.SetPlaceholder(box, I18n.T(placeholder));
            return box;
        }
        public static Button Button(string style, string key, string icon = null, RoutedEventHandler click = null, bool compact = false)
        {
            var content = new StackPanel { Orientation = Orientation.Horizontal };
            if (icon != null) content.Children.Add(new Icon { Kind = icon, Size = 15, Margin = new Thickness(0, 0, 7, 0) });
            content.Children.Add(new TextBlock { Text = I18n.T(key), VerticalAlignment = VerticalAlignment.Center });
            var button = new Button { Content = content };
            button.SetResourceReference(FrameworkElement.StyleProperty, style);
            if (compact) { button.Padding = new Thickness(12, 7, 12, 7); button.MinHeight = 32; }
            if (icon != null && style == "SecondaryButton") ((Icon)content.Children[0]).SetResourceReference(Icon.ForegroundProperty, "B.Blue");
            if (click != null) button.Click += click;
            return button;
        }
        public static void SetButtonText(Button button, string key)
        {
            if (button.Content is StackPanel panel && panel.Children.OfType<TextBlock>().LastOrDefault() is TextBlock text) text.Text = I18n.T(key);
        }
        public static Button IconButton(string icon, string tip, RoutedEventHandler click)
        {
            var button = new Button { Content = new Icon { Kind = icon }, ToolTip = I18n.T(tip) };
            button.SetResourceReference(FrameworkElement.StyleProperty, "IconButton");
            button.Click += click;
            return button;
        }
        public static TextBlock Feedback() => Text("", 12, "B.Muted", margin: new Thickness(0, 10, 0, 0));
        public static Border Notice(string key)
        {
            var row = new DockPanel();
            var icon = new Icon { Kind = "info", Size = 15, Margin = new Thickness(0, 2, 9, 0), VerticalAlignment = VerticalAlignment.Top };
            icon.SetResourceReference(Icon.ForegroundProperty, "B.Blue");
            row.Children.Add(icon);
            row.Children.Add(Text(I18n.T(key), 12, "B.Text2"));
            var border = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Padding = new Thickness(12, 10, 12, 10), Margin = new Thickness(0, 10, 0, 0), Child = row };
            border.SetResourceReference(Border.BackgroundProperty, "B.BlueSoft");
            border.SetResourceReference(Border.BorderBrushProperty, "B.Blue.35");
            return border;
        }
        // Settings section heading with the short orange glowing bar (.settings-section h3::before).
        public static FrameworkElement Section(string key, bool first = false)
        {
            var bar = new Border { Width = 3, Height = 12, CornerRadius = new CornerRadius(2), Margin = new Thickness(0, 0, 8, 0), Effect = Glow("C.Orange", 8) };
            bar.SetResourceReference(Border.BackgroundProperty, "B.Orange");
            var row = new StackPanel { Orientation = Orientation.Horizontal, Children = { bar, Text(I18n.T(key), 12, "B.Orange", FontWeights.SemiBold) } };
            var border = new Border { BorderThickness = new Thickness(0, first ? 0 : 1, 0, 0), Padding = new Thickness(0, first ? 0 : 16, 0, 4), Child = row };
            border.SetResourceReference(Border.BorderBrushProperty, "B.Line");
            return border;
        }
        public static DropShadowEffect Glow(string colorKey, double blur, double opacity = 1)
        {
            var color = Application.Current.TryFindResource(colorKey) is Color c ? c : Colors.White;
            return new DropShadowEffect { Color = color, BlurRadius = blur, ShadowDepth = 0, Opacity = opacity };
        }
        public static ComboBox Select(IEnumerable<(string value, string label)> options, string selected = null)
        {
            var box = new ComboBox();
            box.SetResourceReference(FrameworkElement.StyleProperty, "Select");
            foreach (var (value, label) in options)
            {
                var item = new ComboBoxItem { Tag = value, Content = label };
                box.Items.Add(item);
                if (value == selected) box.SelectedItem = item;
            }
            if (box.SelectedItem == null && box.Items.Count > 0) box.SelectedIndex = 0;
            return box;
        }
        public static string Value(ComboBox box) => (box.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
        public static Badge Badge(string tone, string text) => new Badge { Tone = tone, Text = text };
        public static Avatar Avatar(string text) => new Avatar(text);
    }

    // Circle with the orange→blue→mint gradient ring (.account-avatar).
    public sealed class Avatar : Grid
    {
        public Avatar(string text, string icon = null)
        {
            Width = Height = 26;
            var fill = new System.Windows.Shapes.Ellipse { Effect = Ui.Glow("C.Blue", 10, .25) };
            fill.SetResourceReference(System.Windows.Shapes.Shape.FillProperty, "B.Surface2");
            var ring = new System.Windows.Shapes.Ellipse { StrokeThickness = 1 };
            var gradient = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
            foreach (var (key, offset) in new[] { ("C.Orange", 0.0), ("C.Blue", .55), ("C.Mint", 1.0) })
                gradient.GradientStops.Add(new GradientStop(Application.Current.TryFindResource(key) is Color c ? c : Colors.Gray, offset));
            ring.Stroke = gradient;
            Children.Add(fill);
            Children.Add(ring);
            if (icon != null) Children.Add(new Icon { Kind = icon, Size = 14, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
            else Children.Add(new TextBlock { Text = text, FontSize = 12, FontWeight = FontWeights.Bold, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
        }
    }

    // Indented JSON for event details (the web's JSON.stringify(value, null, 2)).
    public static class PrettyJson
    {
        public static string Format(string json)
        {
            var output = new StringBuilder();
            var indent = 0;
            var quoted = false;
            for (var i = 0; i < json.Length; i++)
            {
                var ch = json[i];
                if (quoted) { output.Append(ch); if (ch == '\\') output.Append(json[++i]); else if (ch == '"') quoted = false; continue; }
                switch (ch)
                {
                    case '"': quoted = true; output.Append(ch); break;
                    case '{': case '[':
                        var close = ch == '{' ? '}' : ']';
                        if (i + 1 < json.Length && json[i + 1] == close) { output.Append(ch).Append(close); i++; break; }
                        output.Append(ch).Append('\n').Append(' ', ++indent * 2); break;
                    case '}': case ']': output.Append('\n').Append(' ', --indent * 2).Append(ch); break;
                    case ',': output.Append(ch).Append('\n').Append(' ', indent * 2); break;
                    case ':': output.Append(": "); break;
                    default: output.Append(ch); break;
                }
            }
            return output.ToString();
        }
    }
}
