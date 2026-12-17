using System;
using System.Collections.Generic;
using System.Threading;
using System.Windows;
using AgentDesk.Core;

namespace AgentDesk
{
    // Command line (development and checks):
    //   --base URL          platform base (default from settings: https://chufa.wang/agents)
    //   --dev-cookie VALUE  sign in to a local dev server (scripts/desktop-dev-server.mjs)
    //   --theme dark|light|system, --lang zh|ja|en, --tab NAME, --select-agent AGENT_ID, --dialog NAME
    //   --bridge-port PORT  run the local service in checks (needs AGENTDESK_DATA)
    //   --attach PATH       add this file to the message form after the first sync, in checks (needs AGENTDESK_DATA)
    //   --screenshot PATH   render the window to PNG after the first sync, then exit
    //   --minimized         start hidden in the tray (used by "start with Windows")
    //   --export-icon PATH  write the brand icon (.ico) and exit
    public partial class App : Application
    {
        public static Dictionary<string, string> Options { get; } = new Dictionary<string, string>();
        public static Settings Settings { get; private set; }
        static Mutex instance;
        static EventWaitHandle showSignal;

        static App() => Libraries.Register();

        protected override void OnStartup(StartupEventArgs e)
        {
            for (var i = 0; i < e.Args.Length; i++)
                if (e.Args[i].StartsWith("--")) Options[e.Args[i].Substring(2)] = i + 1 < e.Args.Length && !e.Args[i + 1].StartsWith("--") ? e.Args[++i] : "true";
            if (Options.TryGetValue("export-icon", out var iconPath)) { Brand.WriteIco(iconPath); Shutdown(); return; }
            // One app per Windows user: a second launch brings the running window forward instead.
            var checks = Options.ContainsKey("screenshot") || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AGENTDESK_DATA"));
            if (!checks)
            {
                var name = "AgentDesk." + Environment.UserName;
                instance = new Mutex(true, name + ".Instance", out var first);
                showSignal = new EventWaitHandle(false, EventResetMode.AutoReset, name + ".Show");
                if (!first) { showSignal.Set(); Shutdown(); return; }
            }
            Settings = Settings.Load();
            if (Options.TryGetValue("theme", out var theme)) Settings.Theme = theme;
            if (Options.TryGetValue("lang", out var language)) Settings.Language = language;
            I18n.SetLanguage(Settings.Language);
            Theme.Initialize(Settings.Theme);
            base.OnStartup(e);
            if (!checks) UpdateFiles.RemoveOldCopies(AppDomain.CurrentDomain.BaseDirectory);
            var window = new MainWindow(Options.TryGetValue("base", out var url) ? url : Settings.BaseUrl, Options.TryGetValue("dev-cookie", out var cookie) ? cookie : "");
            MainWindow = window;
            // A failed click or refresh should not end the app; repeated failures do, because its state is then unreliable.
            var faults = new Queue<DateTime>();
            DispatcherUnhandledException += (s, args) =>
            {
                window.ReportProblem(args.Exception);
                faults.Enqueue(DateTime.UtcNow);
                while (faults.Count > 0 && DateTime.UtcNow - faults.Peek() > TimeSpan.FromSeconds(30)) faults.Dequeue();
                args.Handled = window.IsLoaded && faults.Count < 4;
            };
            AppDomain.CurrentDomain.UnhandledException += (s, args) => { if (args.ExceptionObject is Exception error) window.ReportProblem(error); };
            System.Threading.Tasks.TaskScheduler.UnobservedTaskException += (s, args) => window.ReportProblem(args.Exception);
            if (!Options.ContainsKey("minimized")) window.Show();
            if (!checks)
                new Thread(() => { while (showSignal.WaitOne()) Dispatcher.BeginInvoke(new Action(window.ShowFromTray)); }) { IsBackground = true, Name = "AgentDesk show signal" }.Start();
        }
    }
}
