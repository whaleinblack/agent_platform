using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using Microsoft.Win32;
using AgentDesk.Core;
using AgentDesk.Views;
using Forms = System.Windows.Forms;

namespace AgentDesk
{
    // Desktop shell: tray icon, close-to-tray, start with Windows, alerts when a project needs attention, and
    // update checks with one-click install.
    public partial class MainWindow
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        Forms.NotifyIcon tray;
        Forms.ToolStripMenuItem autostartItem;
        bool exiting, trayHintShown;
        readonly Dictionary<string, string> lastSignals = new Dictionary<string, string>();
        UpdateManifest availableUpdate;
        readonly DispatcherTimer updateTimer = new DispatcherTimer { Interval = TimeSpan.FromHours(6) };

        void InitializeShell()
        {
            Icon = Brand.Render(64);
            if (App.Options.ContainsKey("screenshot")) return;
            tray = new Forms.NotifyIcon { Icon = Brand.TrayIcon(), Text = "Agent 协调台", Visible = true };
            tray.MouseClick += (s, e) => { if (e.Button == Forms.MouseButtons.Left) ShowFromTray(); };
            tray.BalloonTipClicked += (s, e) => OpenNotified();
            BuildTrayMenu();
            I18n.Changed += (s, e) => BuildTrayMenu();
            updateTimer.Tick += async (s, e) => await CheckForUpdates(false);
            updateTimer.Start();
            InitializeUpdates();
            Dispatcher.BeginInvoke(new Action(async () => { await Task.Delay(4000); await CheckForUpdates(false); }), DispatcherPriority.ApplicationIdle);
        }

        void BuildTrayMenu()
        {
            if (tray == null) return;
            var menu = new Forms.ContextMenuStrip();
            menu.Items.Add(I18n.T("打开 Agent 协调台"), null, (s, e) => ShowFromTray());
            menu.Items.Add(I18n.T("本地服务"), null, (s, e) => { ShowFromTray(); OpenBridge(); });
            menu.Items.Add(I18n.T("设置"), null, (s, e) => { ShowFromTray(); OpenAppSettings(); });
            autostartItem = new Forms.ToolStripMenuItem(I18n.T("开机自启")) { Checked = Autostart, CheckOnClick = true };
            autostartItem.CheckedChanged += (s, e) => Autostart = autostartItem.Checked;
            menu.Items.Add(autostartItem);
            menu.Items.Add(new Forms.ToolStripSeparator());
            menu.Items.Add(I18n.T("退出"), null, (s, e) => ExitApp());
            tray.ContextMenuStrip?.Dispose();
            tray.ContextMenuStrip = menu;
        }

        public void ShowFromTray()
        {
            Show();
            if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
            Activate();
            Topmost = true;
            Topmost = false;
            RequestSync();
        }

        public void ExitApp()
        {
            exiting = true;
            Close();
        }

        protected override void OnClosing(CancelEventArgs e)
        {
            // Closing the window keeps the app (and its sync) running in the tray; the tray menu exits.
            if (!exiting && tray != null)
            {
                e.Cancel = true;
                Hide();
                if (!trayHintShown) { trayHintShown = true; tray.ShowBalloonTip(4000, "Agent 协调台", I18n.T("Agent 协调台仍在后台运行，可从托盘图标打开。"), Forms.ToolTipIcon.Info); }
                return;
            }
            base.OnClosing(e);
        }

        protected override void OnClosed(EventArgs e)
        {
            if (tray != null) { tray.Visible = false; tray.Dispose(); }
            // Waits briefly so the local service can save its sessions before an update replaces program files.
            bridge?.Dispose();
            base.OnClosed(e);
            Application.Current.Shutdown();
        }

        // HKCU Run entry; starts hidden in the tray.
        public static bool Autostart
        {
            get { try { using var key = Registry.CurrentUser.OpenSubKey(RunKey); return key?.GetValue("AgentDesk") is string; } catch { return false; } }
            set
            {
                try
                {
                    using var key = Registry.CurrentUser.CreateSubKey(RunKey);
                    if (value) key.SetValue("AgentDesk", $"\"{Process.GetCurrentProcess().MainModule.FileName}\" --minimized");
                    else key.DeleteValue("AgentDesk", false);
                }
                catch { /* Policy may block the Run key; the menu shows the real state next time. */ }
            }
        }

        // A project turning yellow (waiting for you / paused) or red (alert) raises a tray notification.
        void NotifySignals()
        {
            if (tray == null || !projectsLoaded) return;
            foreach (var project in projects)
            {
                var id = J.Str(project, "id");
                var signal = ProjectSignal(project);
                var known = lastSignals.TryGetValue(id, out var previous);
                lastSignals[id] = signal;
                if (!known || previous == signal || (signal != "yellow" && signal != "red")) continue;
                if (IsActive && id == selectedId) continue;
                tray.ShowBalloonTip(6000, J.Str(project, "name"), I18n.T(SignalNames[signal]), signal == "red" ? Forms.ToolTipIcon.Warning : Forms.ToolTipIcon.Info);
            }
        }

        // ---------- updates ----------
        async Task CheckForUpdates(bool interactive)
        {
            try
            {
                var manifest = await UpdateClient.Check();
                availableUpdate = UpdateClient.IsNewer(manifest) ? manifest : null;
                RenderUpdate();
                await PrepareUpdate();
                if (availableUpdate != null && readyUpdate == null && !interactive && tray != null && !IsActive)
                    tray.ShowBalloonTip(6000, "Agent 协调台", I18n.T("发现新版 v{version}", "version", availableUpdate.Version), Forms.ToolTipIcon.Info);
            }
            catch (Exception error) when (!interactive) { Trace.TraceWarning("Update check failed: " + error.Message); }
        }

        void OnOpenAppSettings(object sender, RoutedEventArgs e) => OpenAppSettings();

        // One label on the left, its control on the right.
        static FrameworkElement SettingRow(string label, FrameworkElement control)
        {
            var row = new DockPanel { Margin = new Thickness(0, 10, 0, 0) };
            DockPanel.SetDock(control, Dock.Right);
            row.Children.Add(control);
            var text = Ui.Text(I18n.T(label), 13, "B.Text2");
            text.VerticalAlignment = VerticalAlignment.Center;
            row.Children.Add(text);
            return row;
        }

        void OpenAppSettings()
        {
            // The header's boxes stay the one place that applies and saves these two choices.
            ComboBox Mirror(ComboBox source, string id)
            {
                var box = Ui.Select(source.Items.Cast<ComboBoxItem>().Select(item => ((string)item.Tag, (string)item.Content)), Ui.Value(source));
                box.Width = 160;
                System.Windows.Automation.AutomationProperties.SetAutomationId(box, id);
                box.SelectionChanged += (s, e) =>
                {
                    SelectByTag(source, Ui.Value(box));
                    if (source == LanguageSelect) { CloseDialog(true); OpenAppSettings(); }
                };
                return box;
            }
            var service = new CheckBox { IsChecked = App.Settings.LocalService, IsEnabled = bridge != null, VerticalAlignment = VerticalAlignment.Center };
            service.SetResourceReference(StyleProperty, "Switch");
            service.Click += async (s, e) =>
            {
                App.Settings.LocalService = service.IsChecked == true;
                App.Settings.Save();
                if (App.Settings.LocalService) { bridge.Start(); return; }
                service.IsEnabled = false;
                await Task.Run(() => bridge.Disable());
                service.IsEnabled = true;
            };
            var openService = Ui.Button("SecondaryButton", "本地服务", "network", (s, e) => { CloseDialog(true); OpenBridge(); }, compact: true);
            var status = Ui.Text(I18n.T("当前版本 {version}", "version", BuildInfo.Version), 13, "B.Text2");
            var notes = Ui.Text("", 12, "B.Muted", margin: new Thickness(0, 10, 0, 0));
            var progress = new ProgressBar { Height = 4, Minimum = 0, Maximum = 100, Margin = new Thickness(0, 12, 0, 0), Visibility = Visibility.Collapsed, BorderThickness = new Thickness(0) };
            progress.SetResourceReference(BackgroundProperty, "B.Surface3");
            progress.SetResourceReference(ForegroundProperty, "B.Mint");
            var feedback = Ui.Feedback();
            var autostart = new CheckBox { IsChecked = Autostart, VerticalAlignment = VerticalAlignment.Center };
            System.Windows.Automation.AutomationProperties.SetAutomationId(autostart, "Autostart");
            autostart.SetResourceReference(StyleProperty, "Switch");
            autostart.Click += (s, e) => { Autostart = autostart.IsChecked == true; if (autostartItem != null) autostartItem.Checked = Autostart; };
            var check = Ui.Button("SecondaryButton", "检查更新", "refresh-cw");
            var install = Ui.Button("PrimaryButton", "立即更新并重启", "download");
            install.Visibility = Visibility.Collapsed;
            var busy = false;
            var autoUpdate = new CheckBox { IsChecked = App.Settings.AutoUpdate, IsEnabled = Packaged, VerticalAlignment = VerticalAlignment.Center };
            System.Windows.Automation.AutomationProperties.SetAutomationId(autoUpdate, "AutoUpdate");
            autoUpdate.SetResourceReference(StyleProperty, "Switch");
            autoUpdate.Click += (s, e) => { App.Settings.AutoUpdate = autoUpdate.IsChecked == true; App.Settings.Save(); RenderUpdate(); _ = PrepareUpdate(); };
            void Show(UpdateManifest manifest)
            {
                var newer = manifest != null && UpdateClient.IsNewer(manifest);
                status.Text = newer ? I18n.T("发现新版 v{version}", "version", manifest.Version) + " · " + I18n.T("当前版本 {version}", "version", BuildInfo.Version) : I18n.T("当前版本 {version}", "version", BuildInfo.Version);
                notes.Text = !newer ? "" : manifest.Notes + (readyUpdate != null && App.Settings.AutoUpdate ? "\n" + I18n.T("已下载，等这台电脑上的 Agent 空闲后自动更新。") : App.Settings.UpdateTried == manifest.Version ? "\n" + I18n.T("上次自动更新没有完成，可以点“立即更新并重启”。") : "");
                install.Visibility = newer ? Visibility.Visible : Visibility.Collapsed;
            }
            check.Click += async (s, e) =>
            {
                if (busy) return;
                busy = true;
                check.IsEnabled = false;
                Feedback(feedback, "正在检查更新…");
                try
                {
                    var manifest = await UpdateClient.Check();
                    availableUpdate = UpdateClient.IsNewer(manifest) ? manifest : null;
                    Show(manifest);
                    Feedback(feedback, availableUpdate != null ? "" : I18n.T("已是最新版本。"), availableUpdate != null ? "" : "success", raw: true);
                }
                catch (Exception error) { Feedback(feedback, I18n.T("无法检查更新：{error}", "error", error.Message), "error", raw: true); }
                finally { busy = false; check.IsEnabled = true; }
            };
            install.Click += async (s, e) =>
            {
                if (busy || availableUpdate == null) return;
                if (AgentsBusy() && (string)install.Tag != "confirmed")
                {
                    // The user may still go ahead; their agents register again by themselves.
                    install.Tag = "confirmed";
                    Feedback(feedback, "有 Agent 正在这台电脑上工作，更新会让它们短暂断开。再点一次仍要更新。", "error");
                    return;
                }
                busy = updateDialogBusy = true;
                check.IsEnabled = install.IsEnabled = false;
                try
                {
                    var manifest = availableUpdate;
                    var plan = readyUpdate?.Version == manifest.Version ? readyUpdate : await DownloadUpdate(manifest);
                    Feedback(feedback, "更新已就绪，正在重启…", "success");
                    UpdateFiles.Launch(plan);
                    ExitApp();
                }
                catch (Exception error)
                {
                    Feedback(feedback, error.Message, "error", raw: true);
                    progress.Visibility = Visibility.Collapsed;
                    check.IsEnabled = install.IsEnabled = true;
                    busy = updateDialogBusy = false;
                }
            };
            // A download that runs in the background, started here or automatically, shows its progress while the settings are open.
            void ShowStep(UpdateProgress step)
            {
                progress.Visibility = Visibility.Visible;
                progress.IsIndeterminate = step.Total <= 0;
                if (step.Total > 0) progress.Value = step.Done * 100.0 / step.Total;
                Feedback(feedback, StepText(step), raw: true);
            }
            UpdateProgressed += ShowStep;
            progress.Unloaded += (s, e) => UpdateProgressed -= ShowStep;
            if (updateStep != null) ShowStep(updateStep);
            Show(availableUpdate);
            // Only worth a line once the files are there.
            var forget = Ui.Button("SecondaryButton", "删除模型", "trash-2", compact: true);
            var speechRow = SettingRow("语音输入模型", forget);
            speechRow.Visibility = SpeechPack.Installed ? Visibility.Visible : Visibility.Collapsed;
            forget.Click += (s, e) => { DropSpeech(); SpeechPack.Remove(); speechRow.Visibility = Visibility.Collapsed; Feedback(feedback, "已删除，下次使用语音输入时会重新下载。", "success"); };
            var body = new StackPanel
            {
                Children = {
                    Ui.Section("通用", true),
                    SettingRow("开机自启", autostart), SettingRow("随程序运行本地服务", service), SettingRow("Agent 客户端接入、唤起和报错上报", openService), speechRow,
                    new Border { Height = 12 }, Ui.Section("外观"),
                    SettingRow("主题", Mirror(ThemeSelect, "SettingsTheme")), SettingRow("语言", Mirror(LanguageSelect, "SettingsLanguage")),
                    new Border { Height = 12 }, Ui.Section("版本与更新"), new Border { Height = 8 },
                    SettingRow("自动更新", autoUpdate), new Border { Height = 10 },
                    status, notes, progress, feedback,
                    Ui.Text(I18n.T("自动更新会在后台下载并校验，等这台电脑上没有 Agent 工作、你也没在使用时再替换重启。登录、设置和配对都会保留。"), 12, "B.Muted", margin: new Thickness(0, 14, 0, 0))
                }
            };
            ShowDialog(DialogCard("设置", "Agent 协调台 · " + I18n.T("桌面客户端"), body, new[] { check, install }), () => !busy, check, light: true);
        }
    }
}
