using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Data;
using System.Windows.Markup;

namespace AgentDesk.Core
{
    // Same catalog and rules as the web client: Chinese source text is the key; entries are [ja, en, zh?].
    public static class I18n
    {
        static readonly Dictionary<string, string[]> Catalog = Load();
        public static string Language { get; private set; } = "zh";
        public static event EventHandler Changed;
        public static CultureInfo Culture => new CultureInfo(Language == "ja" ? "ja-JP" : Language == "en" ? "en-US" : "zh-CN");

        static Dictionary<string, string[]> Load()
        {
            using var stream = typeof(I18n).Assembly.GetManifestResourceStream("i18n.json");
            using var reader = new StreamReader(stream, Encoding.UTF8);
            var result = new Dictionary<string, string[]>();
            if (Json.Parse(reader.ReadToEnd()) is Dictionary<string, object> map)
                foreach (var pair in map)
                    if (pair.Value is object[] values) result[pair.Key] = Array.ConvertAll(values, value => value?.ToString() ?? "");
            return result;
        }

        public static void SetLanguage(string value)
        {
            var next = value == "ja" || value == "en" ? value : "zh";
            if (next == Language) return;
            Language = next;
            // XAML translations are held weakly so discarded views can be collected.
            Translations.RemoveAll(reference => !reference.TryGetTarget(out _));
            foreach (var reference in Translations.ToArray()) if (reference.TryGetTarget(out var translation)) translation.Refresh();
            Changed?.Invoke(null, EventArgs.Empty);
        }
        static readonly List<WeakReference<Translation>> Translations = new List<WeakReference<Translation>>();
        internal static void Track(Translation translation) => Translations.Add(new WeakReference<Translation>(translation));

        // T("同步于 {time}", "time", value): placeholders are filled after translation, as on the web.
        public static string T(string key, params object[] pairs)
        {
            key ??= "";
            var text = key;
            if (Catalog.TryGetValue(key, out var entry))
            {
                var candidate = Language == "zh" ? (entry.Length > 2 ? entry[2] : "") : entry[Language == "ja" ? 0 : 1];
                if (!string.IsNullOrEmpty(candidate)) text = candidate;
            }
            if (pairs.Length < 2) return text;
            var values = new Dictionary<string, string>();
            for (var i = 0; i + 1 < pairs.Length; i += 2) values[pairs[i].ToString()] = Convert.ToString(pairs[i + 1], CultureInfo.CurrentCulture);
            return Regex.Replace(text, @"\{(\w+)\}", match => values.TryGetValue(match.Groups[1].Value, out var v) ? v : match.Value);
        }
    }

    // {l:T 项目} in XAML: a live translation that follows language changes.
    [MarkupExtensionReturnType(typeof(object))]
    public sealed class TExtension : MarkupExtension
    {
        public TExtension() { }
        public TExtension(string key) { Key = key; }
        [ConstructorArgument("key")] public string Key { get; set; }
        public override object ProvideValue(IServiceProvider services) =>
            new Binding(nameof(Translation.Value)) { Source = new Translation(Key), Mode = BindingMode.OneWay }.ProvideValue(services);
    }

    public sealed class Translation : INotifyPropertyChanged
    {
        readonly string key;
        public Translation(string key)
        {
            this.key = key;
            I18n.Track(this);
        }
        internal void Refresh() => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(Value)));
        public string Value => I18n.T(key);
        public event PropertyChangedEventHandler PropertyChanged;
    }
}
