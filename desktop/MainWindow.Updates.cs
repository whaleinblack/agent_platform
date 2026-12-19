using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using AgentDesk.Core;
using Forms = System.Windows.Forms;

namespace AgentDesk
{
    // Automatic updates: a new version is downloaded and checked in the background, then installed once no agent on this
    // computer is working and the user is not in the middle of something here. Agents keep their conversations; only the
    // program and its local service restart.
    public partial class MainWindow
    {
        static readonly TimeSpan QuietTime = TimeSpan.FromSeconds(!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AGENTDESK_DATA")) ? 3 : 60);
        readonly DispatcherTimer installTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(5) };
        UpdatePlan readyUpdate;
        bool preparingUpdate, updateDialogBusy;
        DateTime? quietSince;

        // A development build runs the repository's own service and is replaced by building, not by updating.
        public static bool Packaged => File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "bridge", "mcp.mjs"));

        void InitializeUpdates()
        {
            installTimer.Tick += (s, e) => InstallWhenQuiet();
            installTimer.Start();
            var tried = App.Settings.UpdateTried;
            if (tried == "") return;
            if (tried == BuildInfo.Version)
            {
                App.Settings.UpdateTried = "";
                App.Settings.Save();
                tray?.ShowBalloonTip(6000, "Agent 协调台", I18n.T("已更新到 v{version}", "version", BuildInfo.Version), Forms.ToolTipIcon.Info);
            }
            // The helper that started this program is still ending; its folder goes a little later.
            _ = Task.Delay(20000).ContinueWith(t => UpdateFiles.RemoveSessions(AppDomain.CurrentDomain.BaseDirectory));
        }

        // One download per version at a time, shared by the automatic update and the button in the settings.
        Task<UpdatePlan> updateTask;
        string updateTaskVersion = "";
        UpdateProgress updateStep;
        event Action<UpdateProgress> UpdateProgressed;
        Task<UpdatePlan> DownloadUpdate(UpdateManifest manifest)
        {
            if (updateTask != null && updateTaskVersion == manifest.Version && !updateTask.IsFaulted && !updateTask.IsCanceled) return updateTask;
            updateTaskVersion = manifest.Version;
            var report = new Progress<UpdateProgress>(step =>
            {
                if (updateTask == null || updateTask.IsCompleted) return;
                updateStep = step;
                RenderUpdate();
                UpdateProgressed?.Invoke(step);
            });
            var task = UpdateClient.Download(manifest, AppDomain.CurrentDomain.BaseDirectory, report, CancellationToken.None);
            updateTask = task;
            _ = task.ContinueWith(t => { updateStep = null; RenderUpdate(); }, TaskScheduler.FromCurrentSynchronizationContext());
            return task;
        }
        static string Percent(UpdateProgress step) => step.Total > 0 ? ((int)(step.Done * 100 / step.Total)).ToString() : "…";
        static string StepText(UpdateProgress step) => step.Stage == "verify" ? I18n.T("正在校验更新包…") : step.Stage == "unpack" ? I18n.T("正在解压更新… {percent}%", "percent", Percent(step)) : I18n.T("正在下载更新… {percent}%", "percent", Percent(step));

        // One attempt per version without the user; after a failure the button in the settings still works.
        async Task PrepareUpdate()
        {
            var manifest = availableUpdate;
            if (!App.Settings.AutoUpdate || !Packaged || manifest == null || preparingUpdate || updateDialogBusy || readyUpdate?.Version == manifest.Version || App.Settings.UpdateTried == manifest.Version) return;
            preparingUpdate = true;
            try { readyUpdate = await DownloadUpdate(manifest); }
            catch (Exception error) { Trace.TraceWarning("Update download failed: " + error.Message); }
            finally { preparingUpdate = false; RenderUpdate(); }
        }
        void RenderUpdate()
        {
            UpdateDot.Visibility = availableUpdate != null ? Visibility.Visible : Visibility.Collapsed;
            var label = I18n.T("设置");
            if (availableUpdate != null) label += " · " + I18n.T("发现新版 v{version}", "version", availableUpdate.Version)
                + (updateStep != null ? "\n" + StepText(updateStep) : readyUpdate != null && App.Settings.AutoUpdate ? "\n" + I18n.T("已下载，等这台电脑上的 Agent 空闲后自动更新。") : "");
            AppSettingsButton.ToolTip = label;
            System.Windows.Automation.AutomationProperties.SetName(AppSettingsButton, label);
        }

        // The server names the published version with every synchronisation. It is only a hint: what is offered and installed
        // comes from the official manifest, which is asked again after a while if it did not know the version yet.
        string noticedVersion = "";
        DateTime noticeAgain;
        void TakeRelease(System.Collections.Generic.Dictionary<string, object> list)
        {
            var version = J.Str(J.Obj(list, "client"), "version");
            if (!Version.TryParse(version, out var published) || published <= Version.Parse(BuildInfo.Version) || availableUpdate?.Version == version) return;
            if (noticedVersion == version && DateTime.UtcNow < noticeAgain) return;
            noticedVersion = version;
            noticeAgain = DateTime.UtcNow.AddMinutes(5);
            _ = CheckForUpdates(false);
        }

        [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size, Time; }
        [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
        static TimeSpan SinceInput()
        {
            var info = new LastInput { Size = (uint)Marshal.SizeOf(typeof(LastInput)) };
            return GetLastInputInfo(ref info) ? TimeSpan.FromMilliseconds(unchecked((uint)Environment.TickCount - info.Time)) : TimeSpan.Zero;
        }
        bool AgentsBusy()
        {
            if (bridge == null || bridge.State == "off" || bridge.State == "missing" || bridge.State == "no-node") return false;
            // While the service starts or does not answer, nobody knows what the agents are doing.
            return bridge.State != "running" || J.Objs(bridge.Status, "agents").Any(Active) || (J.Num(bridge.Status, "outbox") ?? 0) > 0;
        }
        bool UserBusy() => DialogHost.Content != null || dictation != null || loginPending || messagePending || browserLogin != null || MessageText.Text.Trim() != "" || uploads.Values.Any(items => items.Count > 0) || messageDrafts.Values.Any(draft => (draft.text ?? "").Trim() != "")
            || noteDrafts.Values.Any(draft => ((draft.title ?? "") + draft.text).Trim() != "") || IsActive && SinceInput() < TimeSpan.FromMinutes(5);

        void InstallWhenQuiet()
        {
            if (readyUpdate == null || !App.Settings.AutoUpdate || updateDialogBusy || AgentsBusy() || UserBusy()) { quietSince = null; return; }
            quietSince ??= DateTime.UtcNow;
            if (DateTime.UtcNow - quietSince < QuietTime) return;
            var plan = readyUpdate;
            readyUpdate = null;
            App.Settings.UpdateTried = plan.Version;
            App.Settings.Save();
            plan.Auto = true;
            plan.Minimized = !IsVisible;
            try
            {
                UpdateFiles.Save(plan, Path.Combine(plan.Session, "plan.json"));
                UpdateFiles.Launch(plan);
                ExitApp();
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.ComponentModel.Win32Exception) { Trace.TraceWarning("Update could not start: " + error.Message); }
        }
    }
}
