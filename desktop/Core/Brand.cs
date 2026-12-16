using System;
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace AgentDesk.Core
{
    // The sidebar brand mark (rounded square, orange→blue→mint ring, mint "network" glyph) rendered for the
    // window/tray icon and exported as the .exe icon (AgentDesk.exe --export-icon Assets\AgentDesk.ico).
    public static class Brand
    {
        public static BitmapSource Render(int size, bool dark = true)
        {
            var visual = new DrawingVisual();
            using (var context = visual.RenderOpen())
            {
                var inset = Math.Max(1, size / 24.0);
                var rect = new Rect(inset, inset, size - inset * 2, size - inset * 2);
                var radius = size * 10 / 36.0;
                var ring = new LinearGradientBrush(Color.FromRgb(0xFF, 0x94, 0x47), Color.FromRgb(0x7D, 0xEB, 0xC1), new Point(0, 0), new Point(1, 1));
                ring.GradientStops.Insert(1, new GradientStop(Color.FromRgb(0x5E, 0xAA, 0xFF), .55));
                context.DrawRoundedRectangle(new SolidColorBrush(dark ? Color.FromRgb(0x0C, 0x0E, 0x12) : Color.FromRgb(0xF3, 0xF6, 0xFA)), new Pen(ring, Math.Max(1, size / 18.0)), rect, radius, radius);
                if (Application.Current?.TryFindResource("I.network") is Geometry glyph)
                {
                    var scale = size * 0.58 / 24;
                    var offset = (size - 24 * scale) / 2;
                    context.PushTransform(new MatrixTransform(scale, 0, 0, scale, offset, offset));
                    context.DrawGeometry(null, new Pen(new SolidColorBrush(Color.FromRgb(0x7D, 0xEB, 0xC1)), size >= 32 ? 2 : 2.6) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round, LineJoin = PenLineJoin.Round }, glyph);
                    context.Pop();
                }
            }
            var bitmap = new RenderTargetBitmap(size, size, 96, 96, PixelFormats.Pbgra32);
            bitmap.Render(visual);
            bitmap.Freeze();
            return bitmap;
        }

        static byte[] Png(BitmapSource source)
        {
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(source));
            using var memory = new MemoryStream();
            encoder.Save(memory);
            return memory.ToArray();
        }

        // Multi-size .ico with PNG-compressed entries (16–256 px).
        public static void WriteIco(string path)
        {
            var sizes = new[] { 16, 20, 24, 32, 48, 64, 256 };
            var images = Array.ConvertAll(sizes, size => Png(Render(size)));
            using var file = File.Create(path);
            using var writer = new BinaryWriter(file);
            writer.Write((short)0);
            writer.Write((short)1);
            writer.Write((short)sizes.Length);
            var offset = 6 + 16 * sizes.Length;
            for (var i = 0; i < sizes.Length; i++)
            {
                writer.Write((byte)(sizes[i] >= 256 ? 0 : sizes[i]));
                writer.Write((byte)(sizes[i] >= 256 ? 0 : sizes[i]));
                writer.Write((byte)0);
                writer.Write((byte)0);
                writer.Write((short)1);
                writer.Write((short)32);
                writer.Write(images[i].Length);
                writer.Write(offset);
                offset += images[i].Length;
            }
            foreach (var image in images) writer.Write(image);
        }

        public static System.Drawing.Icon TrayIcon()
        {
            using var memory = new MemoryStream(Png(Render(32)));
            using var bitmap = new System.Drawing.Bitmap(memory);
            return System.Drawing.Icon.FromHandle(bitmap.GetHicon());
        }
    }
}
