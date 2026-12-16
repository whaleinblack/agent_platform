using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using AgentDesk.Core;

namespace AgentDesk.Controls
{
    // Round avatar: the client's mark on its session colour, a person's initial, or @ for everyone.
    public sealed class AgentAvatar : FrameworkElement
    {
        public static readonly DependencyProperty WhoProperty = DependencyProperty.Register(nameof(Who), typeof(Who), typeof(AgentAvatar), new FrameworkPropertyMetadata(null, FrameworkPropertyMetadataOptions.AffectsRender, (d, e) => { var who = e.NewValue as Who; ((AgentAvatar)d).ToolTip = who?.Tip; AutomationProperties.SetName(d, who?.Name ?? ""); }));
        public static readonly DependencyProperty SizeProperty = DependencyProperty.Register(nameof(Size), typeof(double), typeof(AgentAvatar), new FrameworkPropertyMetadata(36.0, FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender));
        // Theme brushes arrive as properties so a theme change repaints the avatar.
        static readonly DependencyProperty FaceProperty = DependencyProperty.Register("Face", typeof(Brush), typeof(AgentAvatar), new FrameworkPropertyMetadata(null, FrameworkPropertyMetadataOptions.AffectsRender));
        static readonly DependencyProperty InkProperty = DependencyProperty.Register("Ink", typeof(Brush), typeof(AgentAvatar), new FrameworkPropertyMetadata(null, FrameworkPropertyMetadataOptions.AffectsRender));
        static readonly Dictionary<string, Geometry> Glyphs = new Dictionary<string, Geometry>();
        static readonly Dictionary<string, Brush> Fills = new Dictionary<string, Brush>();

        public AgentAvatar() { UseLayoutRounding = false; RenderOptions.SetBitmapScalingMode(this, BitmapScalingMode.HighQuality); SetResourceReference(FaceProperty, "B.Surface3"); SetResourceReference(InkProperty, "B.Text"); }
        public Who Who { get => (Who)GetValue(WhoProperty); set => SetValue(WhoProperty, value); }
        public double Size { get => (double)GetValue(SizeProperty); set => SetValue(SizeProperty, value); }
        protected override Size MeasureOverride(Size available) => new Size(Size, Size);

        static Brush Fill(string color)
        {
            if (Fills.TryGetValue(color, out var brush)) return brush;
            brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(color));
            brush.Freeze();
            return Fills[color] = brush;
        }
        static readonly Dictionary<string, ImageSource> Pictures = new Dictionary<string, ImageSource>();
        static ImageSource Picture(string name)
        {
            if (Pictures.TryGetValue(name, out var source)) return source;
            using var stream = typeof(AgentAvatar).Assembly.GetManifestResourceStream("avatars/" + name + ".jpg");
            if (stream == null) return Pictures[name] = null;
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.StreamSource = stream;
            image.EndInit();
            image.Freeze();
            return Pictures[name] = image;
        }
        static Geometry Glyph(string kind)
        {
            if (Glyphs.TryGetValue(kind, out var glyph)) return glyph;
            glyph = Geometry.Parse(Identities.Kinds[kind].Path);
            glyph.Freeze();
            return Glyphs[kind] = glyph;
        }
        protected override void OnRender(DrawingContext context)
        {
            if (Who == null) return;
            var radius = Size / 2;
            var center = new Point(ActualWidth / 2, ActualHeight / 2);
            if (Who.All || Who.Person)
            {
                context.DrawEllipse(Who.All ? Fill("#C2410C") : (Brush)GetValue(FaceProperty), null, center, radius, radius);
                var text = new FormattedText(Who.All ? "@" : Who.Initial, CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, new Typeface(TextElement.GetFontFamily(this), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal), Size * .48, Who.All ? Brushes.White : (Brush)GetValue(InkProperty), VisualTreeHelper.GetDpi(this).PixelsPerDip);
                context.DrawText(text, new Point(center.X - text.Width / 2, center.Y - text.Height / 2));
                return;
            }
            if (Who.Picture != "" && Picture(Who.Picture) is ImageSource picture)
            {
                context.PushClip(new EllipseGeometry(center, radius, radius));
                context.DrawImage(picture, new Rect(center.X - radius, center.Y - radius, Size, Size));
                context.Pop();
                if (Who.Frame != "") Frame(context, center, radius);
                else if (Who.Ring > 0 && TryFindResource(new[] { "B.Orange", "B.Mint", "B.Blue", "B.Danger" }[Who.Ring - 1]) is Brush ring) context.DrawEllipse(null, new Pen(ring, Math.Max(1.5, Size / 18)), center, radius, radius);
                return;
            }
            var kind = Identities.Kinds.ContainsKey(Who.Mark) ? Who.Mark : "other";
            context.DrawEllipse(Fill(Identities.Kinds[kind].Colors[Who.Variant]), null, center, radius, radius);
            var scale = Size * 23 / 40 / 24;
            context.PushTransform(new MatrixTransform(scale, 0, 0, scale, center.X - 12 * scale, center.Y - 12 * scale));
            context.DrawGeometry(Brushes.White, null, Glyph(kind));
            context.Pop();
            if (Who.Frame != "") Frame(context, center, radius);
        }
        // Drawn over the edge, so the avatar keeps its place in every layout.
        void Frame(DrawingContext context, Point center, double radius)
        {
            var width = Math.Max(2, Size / 12);
            context.DrawEllipse(null, new Pen(Fill(Who.Frame), width), center, radius - width / 2 + 1, radius - width / 2 + 1);
        }
    }

    // WPF draws emoji without colour, so the known ones come from a sprite sheet (Assets/emoji.png, 12 columns of 48 px cells).
    public static class EmojiSprites
    {
        static readonly Dictionary<string, ImageSource> Sources = new Dictionary<string, ImageSource>();
        static BitmapImage sheet;
        public static readonly Regex Pattern = new Regex(string.Join("|", Identities.Emoji.OrderByDescending(value => value.Length).Select(Regex.Escape)), RegexOptions.Compiled);

        public static ImageSource Get(string emoji)
        {
            if (Sources.TryGetValue(emoji, out var source)) return source;
            var index = Array.IndexOf(Identities.Emoji, emoji);
            if (index < 0) return null;
            if (sheet == null)
            {
                sheet = new BitmapImage();
                sheet.BeginInit();
                sheet.CacheOption = BitmapCacheOption.OnLoad;
                sheet.StreamSource = typeof(EmojiSprites).Assembly.GetManifestResourceStream("emoji.png");
                sheet.EndInit();
                sheet.Freeze();
            }
            var cell = new CroppedBitmap(sheet, new Int32Rect(index % 12 * 48, index / 12 * 48, 48, 48));
            cell.Freeze();
            return Sources[emoji] = cell;
        }
        public static Image Image(string emoji, double size)
        {
            var image = new Image { Source = Get(emoji), Width = size, Height = size };
            RenderOptions.SetBitmapScalingMode(image, BitmapScalingMode.HighQuality);
            return image;
        }
    }

    // Wrapping text with colour emoji. An emoji outside the set falls back to the system font.
    public sealed class EmojiText : TextBlock
    {
        public static readonly DependencyProperty SourceProperty = DependencyProperty.Register(nameof(Source), typeof(string), typeof(EmojiText), new PropertyMetadata("", (d, e) => ((EmojiText)d).Fill((string)e.NewValue ?? "")));
        // Emoji are pictures, so they are laid out again when the text size changes.
        static EmojiText() => FontSizeProperty.OverrideMetadata(typeof(EmojiText), new FrameworkPropertyMetadata((d, e) => { if (d is EmojiText text && !string.IsNullOrEmpty(text.Source)) text.Fill(text.Source); }));
        public EmojiText() { TextWrapping = TextWrapping.Wrap; }
        public string Source { get => (string)GetValue(SourceProperty); set => SetValue(SourceProperty, value); }
        void Fill(string text)
        {
            Inlines.Clear();
            AutomationProperties.SetName(this, text);
            var from = 0;
            foreach (Match match in EmojiSprites.Pattern.Matches(text))
            {
                if (match.Index > from) Inlines.Add(new Run(text.Substring(from, match.Index - from)));
                Inlines.Add(new InlineUIContainer(EmojiSprites.Image(match.Value, Math.Round(FontSize * 1.3))) { BaselineAlignment = BaselineAlignment.Center });
                from = match.Index + match.Length;
            }
            if (from < text.Length) Inlines.Add(new Run(text.Substring(from)));
        }
    }
}
