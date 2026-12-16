using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using Microsoft.Win32;

namespace AgentDesk.Core
{
    // Dark / light / follow-system, like the web theme bootstrap: swaps the exported token dictionary and
    // matches the native title bar to the sidebar colour.
    public static class Theme
    {
        public static string Mode { get; private set; } = "dark";
        public static string Resolved { get; private set; } = "dark";
        public static event EventHandler Changed;

        public static void Initialize(string mode)
        {
            SystemEvents.UserPreferenceChanged += (s, e) => { if (Mode == "system") Application.Current.Dispatcher.BeginInvoke(new Action(() => Apply(Mode))); };
            Apply(mode);
        }

        public static void Apply(string mode)
        {
            Mode = mode == "light" || mode == "system" ? mode : "dark";
            var resolved = Mode == "system" ? (SystemPrefersDark() ? "dark" : "light") : Mode;
            var resources = Application.Current.Resources.MergedDictionaries;
            var tokens = new ResourceDictionary { Source = new Uri($"pack://application:,,,/AgentDesk;component/Generated/Tokens.{(resolved == "dark" ? "Dark" : "Light")}.xaml") };
            if (resources.Count > 0 && resources[0].Source?.OriginalString.Contains("Generated/Tokens.") == true) resources[0] = tokens;
            else resources.Insert(0, tokens);
            Resolved = resolved;
            foreach (Window window in Application.Current.Windows) StyleTitleBar(window);
            Changed?.Invoke(null, EventArgs.Empty);
        }

        static bool SystemPrefersDark()
        {
            try { return Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1) is int light && light == 0; }
            catch { return true; }
        }

        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
        public static void StyleTitleBar(Window window)
        {
            var handle = new WindowInteropHelper(window).Handle;
            if (handle == IntPtr.Zero) return;
            var dark = Resolved == "dark" ? 1 : 0;
            DwmSetWindowAttribute(handle, 20, ref dark, sizeof(int));
            if (Application.Current.TryFindResource("C.Sidebar") is Color color)
            {
                var caption = color.R | color.G << 8 | color.B << 16;
                DwmSetWindowAttribute(handle, 35, ref caption, sizeof(int));
            }
        }
    }
}
