using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using AgentDesk.Core;

namespace AgentDesk.Controls
{
    // A picture of a message, loaded with the user's sign-in. The last ones stay in memory while the chat is redrawn.
    public sealed class AttachmentImage : ContentControl
    {
        public static Func<string, Task<byte[]>> Load;
        const int Kept = 40;
        static readonly Dictionary<string, Task<ImageSource>> Loaded = new Dictionary<string, Task<ImageSource>>();
        static readonly Queue<string> Order = new Queue<string>();
        public static readonly DependencyProperty FileIdProperty = DependencyProperty.Register(nameof(FileId), typeof(string), typeof(AttachmentImage), new PropertyMetadata("", (d, e) => _ = ((AttachmentImage)d).Show((string)e.NewValue)));
        public string FileId { get => (string)GetValue(FileIdProperty); set => SetValue(FileIdProperty, value); }
        public AttachmentImage() { Focusable = false; }

        static Task<ImageSource> Get(string id)
        {
            if (Loaded.TryGetValue(id, out var known) && !known.IsFaulted) return known;
            if (!Loaded.ContainsKey(id)) Order.Enqueue(id);
            while (Order.Count > Kept) Loaded.Remove(Order.Dequeue());
            return Loaded[id] = Decode(id);
        }
        // Large photographs are decoded small: the chat shows them 280 units wide at most.
        static async Task<ImageSource> Decode(string id) => Pictures.Decode(await Load(id), 560);
        async Task Show(string id)
        {
            Content = null;
            if (string.IsNullOrEmpty(id)) return;
            try
            {
                var source = await Get(id);
                if (id != FileId) return;
                var picture = new Image { Source = source, Stretch = Stretch.Uniform, StretchDirection = StretchDirection.DownOnly };
                RenderOptions.SetBitmapScalingMode(picture, BitmapScalingMode.HighQuality);
                Content = picture;
            }
            catch (Exception error) when (Pictures.Unreadable(error))
            {
                if (id == FileId) Content = new TextBlock { Text = I18n.T(error is ApiError api && api.Code == "FILE_EXPIRED" ? "文件已过期" : "无法显示图片"), FontSize = 12, Opacity = .7 };
            }
        }
    }
}
