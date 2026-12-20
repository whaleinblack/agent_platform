using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

namespace AgentDesk.Core
{
    // Per-user preferences in %APPDATA%\AgentDesk\settings.json (no credentials are stored here).
    public sealed class Settings
    {
        // AGENTDESK_DATA points tests at a temporary folder.
        public static readonly string Folder = Environment.GetEnvironmentVariable("AGENTDESK_DATA") is var data && !string.IsNullOrEmpty(data) ? data : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "AgentDesk");
        static readonly string FilePath = Path.Combine(Folder, "settings.json");
        public string Theme { get; set; } = "dark";
        public string Language { get; set; } = "zh";
        public bool LocalService { get; set; } = true;
        public bool AutoUpdate { get; set; } = true;
        // The version an unattended update was started for; it is not tried twice.
        public string UpdateTried { get; set; } = "";
        // Sizes changed by dragging (MainWindow.Layout.cs); a missing entry means the default.
        public Dictionary<string, double> Layout { get; } = new Dictionary<string, double>();
        public string BaseUrl { get; set; } = "https://chufa.wang/agents";
        // The Agent page shows a list or a grid of tiles.
        public string AgentLayout { get; set; } = "list";

        public static Settings Load()
        {
            var settings = new Settings();
            try
            {
                var data = Json.Parse(File.ReadAllText(FilePath, Encoding.UTF8));
                if (J.Str(data, "theme") is var theme && (theme == "dark" || theme == "light" || theme == "system")) settings.Theme = theme;
                if (J.Str(data, "language") is var language && (language == "zh" || language == "ja" || language == "en")) settings.Language = language;
                if (J.Get(data, "localService") is bool service) settings.LocalService = service;
                if (J.Get(data, "autoUpdate") is bool update) settings.AutoUpdate = update;
                settings.UpdateTried = J.Str(data, "updateTried");
                if (J.Obj(data, "layout") is Dictionary<string, object> layout) foreach (var part in layout.Keys) if (J.Num(layout, part) is double size) settings.Layout[part] = size;
                if (J.Str(data, "agentLayout") == "grid") settings.AgentLayout = "grid";
                if (J.Str(data, "baseUrl") is var url && Uri.TryCreate(url, UriKind.Absolute, out _)) settings.BaseUrl = url;
            }
            catch { /* Missing or unreadable preferences fall back to defaults. */ }
            return settings;
        }

        public void Save()
        {
            try
            {
                Directory.CreateDirectory(Folder);
                File.WriteAllText(FilePath, Json.Write(new Dictionary<string, object> { ["theme"] = Theme, ["language"] = Language, ["baseUrl"] = BaseUrl, ["localService"] = LocalService, ["autoUpdate"] = AutoUpdate, ["updateTried"] = UpdateTried, ["agentLayout"] = AgentLayout, ["layout"] = Layout.ToDictionary(part => part.Key, part => (object)part.Value) }), Encoding.UTF8);
            }
            catch { /* Preferences are a convenience; never block the app on them. */ }
        }
    }
}
