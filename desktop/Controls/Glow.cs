using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;

namespace AgentDesk.Controls
{
    // The project status light: a thin, evenly lit near-white line with a soft coloured glow (no hard outline),
    // the same three layers as the web's box-shadow stack. Red pulses.
    public sealed class SignalLight : Grid
    {
        public static readonly DependencyProperty ToneProperty = DependencyProperty.Register(nameof(Tone), typeof(string), typeof(SignalLight), new PropertyMetadata("off", (d, e) => ((SignalLight)d).Paint()));
        readonly Border wide = new Border(), mid = new Border(), near = new Border(), core = new Border();

        public SignalLight()
        {
            Width = 34;
            HorizontalAlignment = HorizontalAlignment.Left;
            IsHitTestVisible = false;
            foreach (var layer in new[] { wide, mid, near, core }) { layer.CornerRadius = new CornerRadius(2); Children.Add(layer); }
            wide.Margin = new Thickness(-4);
            mid.Margin = new Thickness(-1);
            Loaded += (s, e) => { Core.Theme.Changed += OnTheme; Paint(); };
            Unloaded += (s, e) => Core.Theme.Changed -= OnTheme;
        }
        public string Tone { get => (string)GetValue(ToneProperty); set => SetValue(ToneProperty, value); }
        void OnTheme(object sender, EventArgs e) => Paint();

        void Paint()
        {
            var tone = Tone ?? "off";
            Visibility = tone == "off" ? Visibility.Collapsed : Visibility.Visible;
            if (tone == "off") return;
            var key = char.ToUpperInvariant(tone[0]) + tone.Substring(1);
            var dark = TryFindResource("Theme.IsDark") is bool value && value;
            Height = dark ? 2 : 3;
            var signal = TryFindResource("C.Signal." + key) is Color color ? color : Colors.White;
            core.Background = TryFindResource("B.Signal." + key + ".Core") as Brush ?? Brushes.White;
            near.Background = new SolidColorBrush(signal);
            near.Effect = new BlurEffect { Radius = 3 };
            mid.Background = new SolidColorBrush(signal);
            mid.Effect = new BlurEffect { Radius = dark ? 9 : 8 };
            wide.Background = new SolidColorBrush(Color.FromArgb((byte)(dark ? 140 : 153), signal.R, signal.G, signal.B));
            wide.Effect = new BlurEffect { Radius = dark ? 22 : 18 };
            BeginAnimation(OpacityProperty, tone == "red" ? new DoubleAnimation(1, .45, TimeSpan.FromSeconds(1)) { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever, EasingFunction = new SineEase() } : null);
        }
    }

    // Small glowing dot (connection state, working/waiting markers).
    public sealed class StatusDot : Border
    {
        public static readonly DependencyProperty ToneProperty = DependencyProperty.Register(nameof(Tone), typeof(string), typeof(StatusDot), new PropertyMetadata("", (d, e) => ((StatusDot)d).Paint()));
        public StatusDot()
        {
            Width = Height = 7;
            CornerRadius = new CornerRadius(4);
            VerticalAlignment = VerticalAlignment.Center;
            Loaded += (s, e) => { Core.Theme.Changed += OnTheme; Paint(); };
            Unloaded += (s, e) => Core.Theme.Changed -= OnTheme;
        }
        public string Tone { get => (string)GetValue(ToneProperty); set => SetValue(ToneProperty, value); }
        void OnTheme(object sender, EventArgs e) => Paint();
        void Paint()
        {
            var key = Tone switch { "connected" => "Mint", "working" => "Mint", "error" => "Danger", "owner-required" => "Warning", "waiting" => "Warning", _ => "" };
            if (key == "")
            {
                SetResourceReference(BackgroundProperty, "B.Faint");
                Effect = null;
                BeginAnimation(OpacityProperty, null);
                return;
            }
            SetResourceReference(BackgroundProperty, "B." + key);
            Effect = new DropShadowEffect { Color = TryFindResource("C." + key) is Color color ? color : Colors.White, ShadowDepth = 0, BlurRadius = 10, Opacity = 1 };
            BeginAnimation(OpacityProperty, Tone == "connected" ? new DoubleAnimation(1, .45, TimeSpan.FromSeconds(1.2)) { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever } : null);
        }
    }
}
