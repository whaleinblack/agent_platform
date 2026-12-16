using System;
using System.Windows;
using System.Windows.Documents;
using System.Windows.Media;

namespace AgentDesk.Controls
{
    // A lucide icon (exported geometry "I.<name>") drawn as a 24-unit stroke, like the web's svg { stroke-width: 1.75 }.
    public sealed class Icon : FrameworkElement
    {
        public static readonly DependencyProperty KindProperty = DependencyProperty.Register(nameof(Kind), typeof(string), typeof(Icon), new FrameworkPropertyMetadata(null, FrameworkPropertyMetadataOptions.AffectsRender));
        public static readonly DependencyProperty ForegroundProperty = TextElement.ForegroundProperty.AddOwner(typeof(Icon), new FrameworkPropertyMetadata(Brushes.Gray, FrameworkPropertyMetadataOptions.Inherits | FrameworkPropertyMetadataOptions.AffectsRender));
        public static readonly DependencyProperty StrokeThicknessProperty = DependencyProperty.Register(nameof(StrokeThickness), typeof(double), typeof(Icon), new FrameworkPropertyMetadata(1.75, FrameworkPropertyMetadataOptions.AffectsRender));
        public static readonly DependencyProperty SizeProperty = DependencyProperty.Register(nameof(Size), typeof(double), typeof(Icon), new FrameworkPropertyMetadata(18.0, FrameworkPropertyMetadataOptions.AffectsMeasure));

        public Icon() { SnapsToDevicePixels = false; UseLayoutRounding = false; }
        public string Kind { get => (string)GetValue(KindProperty); set => SetValue(KindProperty, value); }
        public Brush Foreground { get => (Brush)GetValue(ForegroundProperty); set => SetValue(ForegroundProperty, value); }
        public double StrokeThickness { get => (double)GetValue(StrokeThicknessProperty); set => SetValue(StrokeThicknessProperty, value); }
        public double Size { get => (double)GetValue(SizeProperty); set => SetValue(SizeProperty, value); }

        protected override Size MeasureOverride(Size available) => new Size(Size, Size);

        protected override void OnRender(DrawingContext context)
        {
            if (string.IsNullOrEmpty(Kind) || !(TryFindResource("I." + Kind) is Geometry geometry)) return;
            // Drawn at its own size and centred in whatever slot layout gives it.
            var scale = Size / 24;
            var pen = new Pen(Foreground, StrokeThickness) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round, LineJoin = PenLineJoin.Round };
            context.PushTransform(new MatrixTransform(scale, 0, 0, scale, (ActualWidth - Size) / 2, (ActualHeight - Size) / 2));
            context.DrawGeometry(null, pen, geometry);
            context.Pop();
        }
    }
}
