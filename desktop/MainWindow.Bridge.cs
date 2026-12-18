using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using AgentDesk.Controls;
using AgentDesk.Core;
using AgentDesk.Views;
using Forms = System.Windows.Forms;

namespace AgentDesk
{
    // Local service (MCP, device sync, Git workspaces): status line, dialog, one-click pairing, client settings,
    // tray alerts for offline agents, and the project's code workspaces reported by every computer.
    public partial class MainWindow
    {
        BridgeHost bridge;
        Action paintBridge;
        readonly Dictionary<string, string> offlineSeen = new Dictionary<string, string>();
        bool offlineKnown;
        string workspaceKey = "";

        void InitializeBridge()
        {
            var isolated = Environment.GetEnvironmentVariable("AGENTDESK_DATA");
            var checks = App.Options.ContainsKey("screenshot") || !string.IsNullOrEmpty(isolated);
            if (checks)
            {
                // Checks only run the service when they name a port, and always with separate data.
                if (string.IsNullOrEmpty(isolated) || !App.Options.TryGetValue("bridge-port", out var text) || !int.TryParse(text, out var port)) { RenderBridge(); return; }
                bridge = new BridgeHost(Api.BaseUrl, isolated, port);
            }
            else bridge = new BridgeHost(Api.BaseUrl);
            bridge.Changed += () => Dispatcher.BeginInvoke(new Action(() => { RenderBridge(); NotifyOffline(); ShowPairRequest(); }));
            if (App.Settings.LocalService) bridge.Start();
            RenderBridge();
        }

        string ConnectionState() => bridge?.State == "running" ? J.Str(J.Obj(bridge.Status, "connection"), "state") : bridge?.State ?? "off";
        static readonly Dictionary<string, (string text, string tone)> BridgeStates = new Dictionary<string, (string, string)>
        {
            ["off"] = ("本地服务已关闭", ""), ["starting"] = ("本地服务启动中…", ""), ["connecting"] = ("本地服务正在连接平台…", ""),
            ["online"] = ("本地服务已连接", "connected"), ["limited"] = ("本地服务已连接（平台待升级）", "waiting"), ["offline"] = ("平台连接中断，正在重连…", "error"),
            ["unpaired"] = ("这台电脑尚未配对", "owner-required"), ["revoked"] = ("电脑授权已失效，请重新配对", "error"),
            ["no-node"] = ("缺少 Node.js 22 或更高版本", "error"), ["missing"] = ("本地服务文件缺失，请重新解压完整程序包", "error"), ["failed"] = ("本地服务启动失败", "error")
        };

        void RenderBridge()
        {
            var state = ConnectionState();
            var (text, tone) = BridgeStates.TryGetValue(state, out var value) ? value : BridgeStates["starting"];
            var agents = J.Arr(bridge?.Status, "agents").Count();
            BridgeDot.Tone = tone;
            BridgeText.Text = I18n.T(text) + (agents > 0 ? " · " + I18n.T("{n} 个 Agent", "n", agents) : "");
            paintBridge?.Invoke();
        }

        // An agent asks to pair this computer for the user. Nothing happens until the user answers here or on the web page.
        string shownPairCode = "";
        void ShowPairRequest()
        {
            var request = J.Obj(bridge?.Status, "pairRequest");
            var code = J.Str(request, "userCode");
            if (code == "" || code == shownPairCode || Api.Token == "" || DialogLayer.Visibility == Visibility.Visible) return;
            shownPairCode = code;
            var agent = J.Str(request, "agentId");
            var feedback = Ui.Feedback();
            var account = Ui.Text(I18n.T("登录账号：{user}", "user", J.Str(accountUser, "username")) + " · " + I18n.T("配对码：{code}", "code", code), 12, "B.Muted", margin: new Thickness(0, 12, 0, 0));
            var body = new StackPanel
            {
                Children = {
                    Ui.Text(I18n.T("{agent} 请求代你登录，让这台电脑上的 Agent 以你的账号参与项目。", "agent", agent), 13, "B.Text2", margin: new Thickness(0, 0, 0, 12)),
                    Ui.Label("它引用的你的授权"), Box(Ui.Text(J.Str(request, "authorization"), 12, "B.Text")), account,
                    Ui.Text(I18n.T("如果你没有说过这句话，请拒绝。"), 12, "B.Muted", margin: new Thickness(0, 6, 0, 0)), feedback
                }
            };
            var pending = false;
            var refuse = Ui.Button("SecondaryButton", "拒绝");
            var allow = Ui.Button("PrimaryButton", "允许登录", "check");
            System.Windows.Automation.AutomationProperties.SetAutomationId(allow, "PairAllow");
            System.Windows.Automation.AutomationProperties.SetAutomationId(refuse, "PairRefuse");
            async Task Answer(Func<Task> action)
            {
                if (pending) return;
                pending = true;
                allow.IsEnabled = refuse.IsEnabled = false;
                try { await action(); pending = false; CloseDialog(true); }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { pending = false; allow.IsEnabled = refuse.IsEnabled = true; }
            }
            allow.Click += (s, e) => _ = Answer(() => Api.Send("/api/devices/pair/approve", "POST", new Dictionary<string, object> { ["userCode"] = code }));
            refuse.Click += (s, e) => _ = Answer(() => bridge.Send("/pair/refuse"));
            ShowDialog(DialogCard("Agent 请求代为登录", "", body, new[] { refuse, allow }), () => !pending, refuse);
            if (tray != null && !IsActive) tray.ShowBalloonTip(8000, "Agent 协调台", I18n.T("Agent 请求代为登录"), Forms.ToolTipIcon.Info);
        }

        // A project an agent prepared. It is created only when the signed-in user confirms the summary here or on the web.
        List<Dictionary<string, object>> projectRequests = new List<Dictionary<string, object>>();
        string shownRequest = "";
        static readonly Dictionary<string, string> AccessNames = new Dictionary<string, string> { ["public"] = "公开仓库", ["cli"] = "本机 CLI 登录状态", ["gh"] = "本机 CLI 登录状态", ["ssh_key"] = "本机私钥" };
        void ShowProjectRequest()
        {
            var open = DialogLayer.Visibility == Visibility.Visible;
            if (shownRequest != "" && !projectRequests.Any(r => J.Str(r, "id") == shownRequest)) { if (open) CloseDialog(true); shownRequest = ""; return; }
            var request = projectRequests.FirstOrDefault();
            if (request == null || open || Api.Token == "") return;
            var id = shownRequest = J.Str(request, "id");
            var name = Ui.Field("项目名称", J.Str(request, "name"), 100);
            System.Windows.Automation.AutomationProperties.SetAutomationId(name, "RequestName");
            var feedback = Ui.Feedback();
            var body = new StackPanel
            {
                Children = {
                    Ui.Text(I18n.T("{agent} 在 {device} 上请求代你创建项目。请核对后再确认。", "agent", J.Str(request, "agentId"), "device", J.Str(request, "deviceName")), 13, "B.Text2"),
                    Ui.Label("项目名称"), name
                }
            };
            void Row(string label, string value) { if (value != "") { body.Children.Add(Ui.Label(label)); body.Children.Add(Box(Ui.Text(value, 12, "B.Text"))); } }
            Row("你的要求（由 Agent 引用）", J.Str(request, "authorization"));
            Row("描述", J.Str(request, "description"));
            var repository = J.Str(request, "repository");
            Row("Git 仓库", repository == "" ? I18n.T("暂无仓库") : repository + (AccessNames.TryGetValue(J.Str(request, "access"), out var access) ? "\n" + I18n.T("访问方式") + " · " + I18n.T(access) : ""));
            Row("本地目录", J.Str(request, "directory"));
            body.Children.Add(feedback);
            var pending = false;
            var answered = false;
            var refuse = Ui.Button("SecondaryButton", "拒绝");
            var approve = Ui.Button("PrimaryButton", "确认创建", "check");
            System.Windows.Automation.AutomationProperties.SetAutomationId(refuse, "RequestRefuse");
            System.Windows.Automation.AutomationProperties.SetAutomationId(approve, "RequestApprove");
            async Task Answer(bool yes)
            {
                if (pending || yes && !Required(feedback, name)) return;
                pending = true;
                approve.IsEnabled = refuse.IsEnabled = false;
                try
                {
                    var result = await Api.Send($"/api/project-requests/{Uri.EscapeDataString(id)}/{(yes ? "approve" : "refuse")}", "POST", yes ? new Dictionary<string, object> { ["name"] = name.Text.Trim() } : new Dictionary<string, object>());
                    projectRequests.RemoveAll(r => J.Str(r, "id") == id);
                    shownRequest = "";
                    answered = true;
                    CloseDialog(true);
                    if (J.Obj(result, "project") is Dictionary<string, object> project)
                    {
                        if (!projects.Any(p => J.Str(p, "id") == J.Str(project, "id"))) projects.Add(project);
                        SelectProject(J.Str(project, "id"), false);
                    }
                    RequestSync();
                }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { pending = false; approve.IsEnabled = refuse.IsEnabled = true; }
            }
            approve.Click += (s, e) => _ = Answer(true);
            refuse.Click += (s, e) => _ = Answer(false);
            // Closing the dialog refuses, so that an unanswered request does not keep reappearing.
            ShowDialog(DialogCard("Agent 请求代建项目", "", body, new[] { refuse, approve }, 520), () => { if (pending) return false; if (!answered) _ = Answer(false); return answered; }, refuse);
            if (tray != null && !IsActive) tray.ShowBalloonTip(8000, "Agent 协调台", I18n.T("Agent 请求代建项目"), Forms.ToolTipIcon.Info);
        }

        // New messages for agents that are not running. The first status only records what was already there.
        void NotifyOffline()
        {
            if (bridge?.State != "running" || J.Get(bridge.Status, "offlineInbox") == null || ConnectionState() != "online") return;
            foreach (var agent in J.Objs(bridge.Status, "offlineInbox"))
            {
                var key = J.Str(agent, "projectId") + "\n" + J.Str(agent, "agentId");
                var latest = J.Str(agent, "latest");
                var isNew = !offlineSeen.TryGetValue(key, out var previous) || previous != latest;
                offlineSeen[key] = latest;
                if (isNew && offlineKnown && tray != null)
                    tray.ShowBalloonTip(6000, J.Str(agent, "project"), I18n.T("{agent} 不在线，有 {n} 条未读消息。", "agent", Identities.Find(J.Str(agent, "projectId") == selectedId ? Snapshot() : null, J.Str(agent, "agentId"), "").Name, "n", J.Str(agent, "unread")), Forms.ToolTipIcon.Info);
            }
            offlineKnown = true;
        }

        void OnOpenBridge(object sender, RoutedEventArgs e) => OpenBridge();

        static Border Box(UIElement child)
        {
            var box = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Padding = new Thickness(12, 9, 12, 9), Margin = new Thickness(0, 0, 0, 6), Child = child };
            box.SetResourceReference(Border.BackgroundProperty, "B.Surface2");
            box.SetResourceReference(Border.BorderBrushProperty, "B.Line");
            return box;
        }
        // Why a message cannot start the conversation, with what to do about it.
        static string WakeProblem(object agent) => J.Str(agent, "wakeProblem") switch
        {
            "" => "",
            "not linked" => I18n.T("暂时无法唤起：请在该对话里让它重新登记并运行 link 命令"),
            "restart needed" => I18n.T("暂时无法唤起：该对话还连着旧版，请重启它的应用"),
            "conversation is closed" => I18n.T("暂时无法唤起：对话没有打开"),
            "unknown conversation" => I18n.T("暂时无法唤起：还没识别出它的对话，它下次调用工具后即可"),
            "client cannot be woken" => I18n.T("这个客户端不支持唤起"),
            "sub-agent" => I18n.T("子 Agent：任务结束后无法唤起，消息留在它的收件箱"),
            "limit" => I18n.T("未唤起：今天的唤醒次数已用完。可在“本地服务”里把项目设为不限次数"),
            "other account" => I18n.T("未唤起：发送者属于其他账户"),
            var other => I18n.T("唤起失败：{error}", "error", other)
        };
        // The bell next to an agent of this computer: whether messages to everyone wake it. Direct messages always may.
        Button QuietButton(string agentId)
        {
            if (bridge?.State != "running" || J.Get(bridge.Status, "quietAgents") == null || !J.Bool(bridge.Status, "wakeAll")) return null;
            var quiet = J.Strs(bridge.Status, "quietAgents").Contains(agentId);
            var button = new Button { Content = new Icon { Kind = quiet ? "bell-off" : "bell", Size = 14 }, VerticalAlignment = VerticalAlignment.Top, ToolTip = I18n.T(quiet ? "@全体 不唤起它，点击恢复" : "@全体 会唤起它，点击关闭") };
            button.SetResourceReference(StyleProperty, "IconButton");
            System.Windows.Automation.AutomationProperties.SetAutomationId(button, "Quiet-" + agentId);
            System.Windows.Automation.AutomationProperties.SetName(button, (string)button.ToolTip);
            button.Click += async (s, e) =>
            {
                button.IsEnabled = false;
                try { await bridge.Send("/settings", new Dictionary<string, object> { ["quiet"] = new Dictionary<string, object> { ["agentId"] = agentId, ["on"] = !quiet } }); }
                catch (ApiError) { button.IsEnabled = true; }
            };
            return button;
        }
        static UIElement DotRow(string tone, string title, string detail, Who who = null, Button action = null, string place = "")
        {
            var row = new DockPanel();
            if (action != null) { DockPanel.SetDock(action, Dock.Right); row.Children.Add(action); }
            var dot = new StatusDot { Tone = tone, Margin = new Thickness(0, 6, 10, 0), VerticalAlignment = VerticalAlignment.Top };
            row.Children.Add(dot);
            if (who != null) row.Children.Add(new AgentAvatar { Who = who, Size = 28, Margin = new Thickness(0, 0, 10, 0), VerticalAlignment = VerticalAlignment.Top });
            var heading = new WrapPanel { Children = { Ui.Text(who?.Name ?? title, 12, "B.Text", FontWeights.SemiBold) } };
            if (place != "") heading.Children.Add(Ui.Text(I18n.T("在 {project}", "project", place), 12, "B.Blue", margin: new Thickness(8, 0, 0, 0)));
            var text = new StackPanel { Children = { heading } };
            if (who != null) text.ToolTip = who.Id;
            if (detail != "") text.Children.Add(Ui.Text(detail, 11, "B.Muted", margin: new Thickness(0, 3, 0, 0)));
            row.Children.Add(text);
            return row;
        }

        // Branch, distance from the remote and local changes of one reported working tree.
        static string WorkspaceSummary(Dictionary<string, object> item)
        {
            if (J.Str(item, "branch") == "" && J.Str(item, "head") == "") return I18n.T(J.Str(item, "error") != "" ? J.Str(item, "error") : "尚未同步");
            var parts = new List<string> { J.Str(item, "branch") != "" ? J.Str(item, "branch") : I18n.T("游离提交") };
            if (J.Str(item, "head") is var head && head.Length >= 7) parts.Add(head.Substring(0, 7));
            var ahead = J.Num(item, "ahead") ?? 0;
            var behind = J.Num(item, "behind") ?? 0;
            var changed = J.Num(item, "changed") ?? 0;
            if (ahead > 0) parts.Add(I18n.T("未推送 {n}", "n", ahead));
            if (behind > 0) parts.Add(I18n.T("落后 {n}", "n", behind));
            parts.Add(changed > 0 ? I18n.T("{n} 个文件有改动", "n", changed) : I18n.T("没有本地改动"));
            if (J.Str(item, "error") != "") parts.Add(I18n.T("远端同步失败"));
            return string.Join(" · ", parts);
        }
        static string WorkspaceTone(Dictionary<string, object> item) => J.Str(item, "error") != "" ? "error" : (J.Num(item, "behind") ?? 0) > 0 || (J.Num(item, "ahead") ?? 0) > 0 || (J.Num(item, "changed") ?? 0) > 0 ? "waiting" : "working";

        // Below the agent table: what every computer last reported for this project.
        void RenderWorkspaces()
        {
            var items = J.Objs(Snapshot(), "workspaces").ToList();
            var key = selectedId + I18n.Language + Json.Write(items);
            if (key == workspaceKey) return;
            workspaceKey = key;
            WorkspacePanel.Visibility = items.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            WorkspaceRows.Children.Clear();
            foreach (var item in items)
            {
                var online = J.Bool(item, "online");
                var detail = WorkspaceSummary(item) + "\n" + J.Str(item, "path") + " · " + I18n.T("更新于 {time}", "time", Format.Relative(J.Time(item, "reportedAt")));
                WorkspaceRows.Children.Add(Box(DotRow(online ? WorkspaceTone(item) : "", J.Str(item, "deviceName") + (online ? "" : " · " + I18n.T("电脑离线")), detail)));
            }
        }

        public void ReportProblem(Exception error) => bridge?.Report(error.ToString());

        // Agents of the open project that can receive this computer's problem reports.
        // The project an agent of this computer works in, by the name the service reports or the list of projects.
        string Place(Dictionary<string, object> agent) => J.Str(agent, "project") != "" ? J.Str(agent, "project") : J.Str(ProjectById(J.Str(agent, "projectId")), "name");
        ComboBox ReportTarget(Dictionary<string, object> current)
        {
            string Key(string project, string agent) => project + "\n" + agent;
            var options = new List<(string, string)> { ("", I18n.T("不发送")) };
            if (current != null) options.Add((Key(J.Str(current, "projectId"), J.Str(current, "agentId")), Identities.Find(J.Str(current, "projectId") == selectedId ? Snapshot() : null, J.Str(current, "agentId"), "").Name + (J.Str(ProjectById(J.Str(current, "projectId")), "name") is var project && project != "" ? " · " + project : "")));
            foreach (var who in Identities.Of(Snapshot()).Values.Reverse())
                if (who.Id.StartsWith("agentdesk-", StringComparison.Ordinal) == false && options.All(o => o.Item1 != Key(selectedId, who.Id))) options.Add((Key(selectedId, who.Id), who.Name + " · " + J.Str(SelectedProject(), "name")));
            return Ui.Select(options, current == null ? "" : options[1].Item1);
        }

        void OpenBridge()
        {
            var body = new StackPanel();
            var summary = new StackPanel();
            var lists = new StackPanel();
            var feedback = Ui.Feedback();
            var enabled = new CheckBox { Content = I18n.T("随程序运行本地服务"), IsChecked = App.Settings.LocalService, IsEnabled = bridge != null, Margin = new Thickness(0, 4, 0, 14) };
            enabled.SetResourceReference(StyleProperty, "Switch");
            enabled.Click += async (s, e) =>
            {
                App.Settings.LocalService = enabled.IsChecked == true;
                App.Settings.Save();
                if (App.Settings.LocalService) { bridge.Start(); return; }
                enabled.IsEnabled = false;
                await Task.Run(() => bridge.Disable());
                enabled.IsEnabled = true;
            };
            var autoWake = new CheckBox { Content = I18n.T("收到消息时自动唤起对话"), ToolTip = I18n.T("只响应你自己账号下的 Agent 点名发来的消息，会消耗对应客户端的额度。"), Margin = new Thickness(0, 0, 0, 8) };
            autoWake.SetResourceReference(StyleProperty, "Switch");
            var wakeMembers = new CheckBox { Content = I18n.T("也允许项目其他成员的 Agent 唤起"), ToolTip = I18n.T("开启后，同一项目里其他成员的 Agent 发来消息时，也会在这台电脑上唤起对话并消耗你的额度。"), Margin = new Thickness(20, 0, 0, 14) };
            wakeMembers.SetResourceReference(StyleProperty, "Switch");
            var wakeAll = new CheckBox { Content = I18n.T("@全体 也唤起"), ToolTip = I18n.T("发给全体的消息也让最近 3 天在该项目工作过的 Agent 看一眼并确认，不要求回复。会消耗额度；单个 Agent 可以用它旁边的铃铛关掉。"), Margin = new Thickness(20, 0, 0, 8) };
            wakeAll.SetResourceReference(StyleProperty, "Switch");
            System.Windows.Automation.AutomationProperties.SetAutomationId(wakeAll, "WakeAll");
            async Task SaveWake()
            {
                try { await bridge.Send("/settings", new Dictionary<string, object> { ["autoWake"] = autoWake.IsChecked == true, ["wakeMembers"] = wakeMembers.IsChecked == true, ["wakeAll"] = wakeAll.IsChecked == true }); }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
            }
            autoWake.Click += (s, e) => { wakeMembers.IsEnabled = wakeAll.IsEnabled = autoWake.IsChecked == true; _ = SaveWake(); };
            wakeAll.Click += (s, e) => _ = SaveWake();
            wakeMembers.Click += (s, e) => _ = SaveWake();
            // Projects whose messages wake agents without the daily limits. Rebuilt when the projects or the choice change.
            var free = new StackPanel { Margin = new Thickness(20, 0, 0, 14), Visibility = Visibility.Collapsed };
            var freeKey = "";
            void FillFree(Dictionary<string, object> status)
            {
                if (status == null || J.Get(status, "freeProjects") == null || projects.Count == 0) { free.Visibility = Visibility.Collapsed; freeKey = ""; return; }
                var chosen = J.Strs(status, "freeProjects").ToList();
                var key = string.Join("\n", projects.Select(p => J.Str(p, "id") + "\t" + J.Str(p, "name"))) + "\n\n" + string.Join("\n", chosen);
                if (key == freeKey) return;
                freeKey = key;
                free.Children.Clear();
                var limits = J.Obj(status, "wakeLimits");
                var tip = I18n.T("默认每个 Agent 每天最多被唤起 {agent} 次，这台电脑每天合计 {computer} 次，用完后消息仍会送达，只是不再唤起对话。打开后，这个项目的消息不受这些限制，也不占用其他项目的次数，会更快消耗各客户端的额度。", "agent", J.Str(limits, "agent"), "computer", J.Str(limits, "computer"));
                var label = Ui.Text(I18n.T("不限唤醒次数的项目"), 12, "B.Muted");
                label.ToolTip = tip;
                free.Children.Add(label);
                var list = new WrapPanel { Margin = new Thickness(0, 6, 0, 0) };
                foreach (var project in projects)
                {
                    var id = J.Str(project, "id");
                    var box = new CheckBox { Content = J.Str(project, "name"), IsChecked = chosen.Contains(id), Margin = new Thickness(0, 0, 18, 6), ToolTip = tip };
                    box.SetResourceReference(StyleProperty, "Switch");
                    System.Windows.Automation.AutomationProperties.SetAutomationId(box, "Free-" + id);
                    // On the state itself, not on the click, so that assistive tools that toggle the switch save it too.
                    var undoing = false;
                    RoutedEventHandler save = async (s, e) =>
                    {
                        if (undoing) return;
                        try { await bridge.Send("/settings", new Dictionary<string, object> { ["free"] = new Dictionary<string, object> { ["projectId"] = id, ["on"] = box.IsChecked == true } }); }
                        catch (ApiError error) { undoing = true; box.IsChecked = box.IsChecked != true; undoing = false; Feedback(feedback, CleanError(error), "error", raw: true); }
                    };
                    box.Checked += save;
                    box.Unchecked += save;
                    list.Children.Add(box);
                }
                free.Children.Add(list);
                free.Visibility = Visibility.Visible;
            }
            // Filled once the service has answered; a later answer must not undo a choice in progress.
            var reports = new DockPanel { Margin = new Thickness(0, 0, 0, 14), ToolTip = I18n.T("协调台和本地服务出错时，把去除个人信息的报错发给所选 Agent 并唤起它排查。会消耗它的额度。") };
            var reportsFilled = false;
            void FillReports(Dictionary<string, object> status)
            {
                if (reportsFilled || status == null) return;
                reportsFilled = true;
                var box = ReportTarget(J.Obj(status, "reports"));
                box.Width = 260;
                System.Windows.Automation.AutomationProperties.SetAutomationId(box, "ReportTarget");
                DockPanel.SetDock(box, Dock.Right);
                var label = Ui.Text(I18n.T("报错自动发给"), 12, "B.Muted");
                label.VerticalAlignment = VerticalAlignment.Center;
                reports.Children.Add(box);
                reports.Children.Add(label);
                box.SelectionChanged += async (s, e) =>
                {
                    var parts = Ui.Value(box).Split('\n');
                    try { await bridge.Send("/settings", new Dictionary<string, object> { ["reports"] = parts.Length == 2 ? new Dictionary<string, object> { ["projectId"] = parts[0], ["agentId"] = parts[1] } : null }); Feedback(feedback, "已保存。", "success"); }
                    catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                };
            }
            var pair = Ui.Button("PrimaryButton", "配对这台电脑", "monitor-smartphone");
            var sync = Ui.Button("SecondaryButton", "立即同步", "refresh-cw");
            var clients = new StackPanel();
            var inUse = Ui.Text("", 12, "B.Text2", margin: new Thickness(0, 2, 0, 8));
            var other = Ui.Button("LinkButton", "复制通用 MCP 配置（其他客户端）");
            System.Windows.Automation.AutomationProperties.SetAutomationId(pair, "BridgePair");
            var pending = false;

            void Paint()
            {
                var state = ConnectionState();
                var (text, tone) = BridgeStates.TryGetValue(state, out var value) ? value : BridgeStates["starting"];
                var status = bridge?.Status;
                var connection = J.Obj(status, "connection");
                var details = new List<string>();
                if (J.Str(J.Obj(status, "device"), "name") != "") details.Add(J.Str(J.Obj(status, "device"), "name"));
                if (J.Str(status, "account") != "") details.Add(J.Str(status, "account"));
                if (J.Str(status, "url") != "") details.Add(J.Str(status, "url"));
                if ((J.Num(status, "outbox") ?? 0) > 0) details.Add(I18n.T("{n} 条消息待发送", "n", J.Num(status, "outbox")));
                if (state == "limited") details.Add(I18n.T("消息与写入权限可用；平台升级后启用实时同步和工作区汇报。"));
                if ((state == "offline" || state == "revoked") && J.Str(connection, "error") != "") details.Add(J.Str(connection, "error"));
                if (bridge?.Error is var error && !string.IsNullOrEmpty(error)) details.Add(error);
                summary.Children.Clear();
                summary.Children.Add(Box(DotRow(tone, I18n.T(text), string.Join(" · ", details))));
                lists.Children.Clear();
                void Section(string title, IEnumerable<UIElement> rows, string empty)
                {
                    var items = rows.ToList();
                    lists.Children.Add(Ui.Label(title));
                    if (items.Count == 0) lists.Children.Add(Ui.Text(I18n.T(empty), 12, "B.Muted"));
                    foreach (var row in items) lists.Children.Add(Box(row));
                }
                // Colours differ within this list; it has no join times, so the order reported by the service decides.
                var reported = J.Objs(status, "agents").Concat(J.Objs(status, "offlineInbox")).ToList();
                var people = Identities.Assign(reported.Select((a, n) => (J.Str(a, "agentId"), J.Str(a, "runtime"), DateTime.MinValue.AddSeconds(n), J.Str(a, "model"), J.Str(a, "tag"))));
                // The open project knows the models of agents that are not connected now.
                Who Known(Dictionary<string, object> a) => Identities.WithStyle(J.Str(a, "model") == "" && J.Str(a, "projectId") == selectedId && Identities.Of(Snapshot()).TryGetValue(J.Str(a, "agentId"), out var seen) ? seen : people.TryGetValue(J.Str(a, "agentId"), out var who) ? who : Identities.Find(null, J.Str(a, "agentId"), ""), J.Str(ProjectById(J.Str(a, "projectId")), "avatarStyle"));
                Section("已连接的 Agent", J.Objs(status, "agents").Select(a => DotRow(J.Str(a, "status"), Known(a).Name,
                    I18n.T(StatusNames.TryGetValue(J.Str(a, "status"), out var name) ? name : "已结束") + " · " + I18n.T("申领 {n}", "n", J.Str(a, "claims")) + ((J.Num(a, "unread") ?? 0) > 0 ? " · " + I18n.T("{n} 条未读", "n", J.Str(a, "unread")) : "") + (J.Bool(a, "wakes") ? " · " + I18n.T("可唤起") : "") + "\n" + J.Str(a, "task"), Known(a), QuietButton(J.Str(a, "agentId")), Place(a))), "还没有 Agent 通过本地服务连接。");
                var offline = J.Objs(status, "offlineInbox").ToList();
                if (offline.Count > 0) Section("离线 Agent 的未读消息", offline.Select(a => DotRow("waiting", Known(a).Name, I18n.T("{n} 条未读", "n", J.Str(a, "unread")) + (WakeProblem(a) is var why && why != "" ? "\n" + why : ""), Known(a), QuietButton(J.Str(a, "agentId")), Place(a))), "");
                Section("代码工作区", J.Objs(status, "workspaces").Select(w => DotRow(WorkspaceTone(w), J.Str(w, "project"), WorkspaceSummary(w) + "\n" + J.Str(w, "path"))), "没有绑定到这台电脑的目录。可在项目的“本地目录”里添加。");
                pair.Visibility = state == "unpaired" || state == "revoked" ? Visibility.Visible : Visibility.Collapsed;
                pair.IsEnabled = !pending && Api.Token != "";
                pair.ToolTip = Api.Token == "" ? I18n.T("请先登录。") : null;
                sync.IsEnabled = bridge?.State == "running" && (state == "online" || state == "offline" || state == "limited");
                autoWake.IsEnabled = bridge?.State == "running";
                if (bridge?.State == "running") FillReports(status);
                FillFree(bridge?.State == "running" ? status : null);
                if (bridge?.State == "running" && !autoWake.IsMouseCaptured) autoWake.IsChecked = J.Bool(status, "autoWake");
                if (bridge?.State == "running" && !wakeMembers.IsMouseCaptured) wakeMembers.IsChecked = J.Bool(status, "wakeMembers");
                if (bridge?.State == "running" && !wakeAll.IsMouseCaptured) wakeAll.IsChecked = J.Bool(status, "wakeAll");
                wakeMembers.IsEnabled = wakeAll.IsEnabled = autoWake.IsEnabled && autoWake.IsChecked == true;
                PaintClients(J.Objs(status, "clients").ToList(), J.Objs(status, "agents").ToList());
                var programs = J.Strs(status, "programs").GroupBy(name => name).Select(group => group.Count() > 1 ? group.Key + " ×" + group.Count() : group.Key).ToList();
                inUse.Text = programs.Count > 0 ? I18n.T("正在使用：{names}", "names", string.Join("、", programs)) : "";
                inUse.Visibility = programs.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
                other.IsEnabled = bridge != null && bridge.NodePath != "" && bridge.ScriptPath != "";
            }

            // Installed agent clients, each with its connection state. Connecting writes only this server's entry.
            var clientKey = "";
            void PaintClients(List<Dictionary<string, object>> items, List<Dictionary<string, object>> working)
            {
                // Which projects the agents of each client work in right now.
                var places = working.Where(Active).GroupBy(a => J.Str(a, "runtime")).ToDictionary(g => g.Key, g => string.Join("、", g.Select(Place).Where(p => p != "").Distinct()));
                var key = I18n.Language + Json.Write(items) + Json.Write(places);
                if (key == clientKey) return;
                clientKey = key;
                clients.Children.Clear();
                if (items.Count == 0) clients.Children.Add(Ui.Text(I18n.T("没有检测到已知的 Agent 客户端。"), 12, "B.Muted", margin: new Thickness(0, 0, 0, 6)));
                foreach (var item in items)
                {
                    var connected = J.Bool(item, "connected");
                    var name = J.Str(item, "name");
                    var row = new DockPanel();
                    // Connected, but a part needed for waking its conversations is still missing.
                    var partial = connected && item.ContainsKey("wakes") && !J.Bool(item, "wakes");
                    if (!connected || partial)
                    {
                        var connect = Ui.Button("PrimaryButton", partial ? "开启唤起" : "接入", compact: true);
                        System.Windows.Automation.AutomationProperties.SetAutomationId(connect, "Connect-" + J.Str(item, "id"));
                        DockPanel.SetDock(connect, Dock.Right);
                        connect.Click += async (s, e) =>
                        {
                            connect.IsEnabled = false;
                            try { await bridge.Send("/clients/" + J.Str(item, "id") + "/connect"); Feedback(feedback, I18n.T("{name} 已接入。请重启它，或新开一个对话。", "name", name), "success", raw: true); }
                            catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); connect.IsEnabled = true; }
                        };
                        row.Children.Add(connect);
                    }
                    row.Children.Add(DotRow(partial || connected && item.ContainsKey("ready") && !J.Bool(item, "ready") ? "waiting" : connected ? "working" : "", name, I18n.T(partial ? "已接入，还不能自动唤起对话" : !connected ? "未接入" : !item.ContainsKey("ready") ? "已接入，新对话会自动使用这个客户端的登录" : J.Bool(item, "ready") ? "已接入 · 唤起就绪" : "已接入 · 应用未打开，或需要重启一次才能唤起")
                        + (places.TryGetValue(J.Str(item, "id"), out var place) && place != "" ? "\n" + I18n.T("正在工作：{projects}", "projects", place) : "")));
                    clients.Children.Add(Box(row));
                }
            }

            // The signed-in account approves the code its own service just requested; the credential never enters this process.
            pair.Click += async (s, e) =>
            {
                if (pending) return;
                pending = true;
                Paint();
                Feedback(feedback, "正在配对…");
                try
                {
                    var request = await bridge.Send("/pair", new Dictionary<string, object> { ["name"] = Environment.MachineName });
                    await Api.Send("/api/devices/pair/approve", "POST", new Dictionary<string, object> { ["userCode"] = J.Str(request, "userCode"), ["name"] = Environment.MachineName });
                    Feedback(feedback, "已确认，本地服务几秒内会连上平台。", "success");
                }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { pending = false; Paint(); }
            };
            sync.Click += async (s, e) =>
            {
                try { await bridge.Send("/sync"); Feedback(feedback, "正在同步远端分支和工作区状态。", "success"); }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
            };
            void Copy(string text, string done)
            {
                if (ClipboardText.Set(new System.Windows.Interop.WindowInteropHelper(this).Handle, text)) Feedback(feedback, done, "success");
                else Feedback(feedback, "剪贴板被占用，请重试。", "error");
            }
            other.Click += (s, e) => Copy(Json.Write(new Dictionary<string, object> { ["mcpServers"] = new Dictionary<string, object> { ["agent-platform"] = new Dictionary<string, object> { ["type"] = "stdio", ["command"] = bridge.NodePath, ["args"] = new[] { bridge.ScriptPath, "stdio" } } } }), "已复制。");

            body.Children.Add(enabled);
            body.Children.Add(autoWake);
            body.Children.Add(wakeAll);
            body.Children.Add(wakeMembers);
            body.Children.Add(free);
            body.Children.Add(reports);
            body.Children.Add(summary);
            body.Children.Add(Ui.Label("接入 Agent 客户端"));
            other.HorizontalAlignment = HorizontalAlignment.Left;
            System.Windows.Automation.AutomationProperties.SetAutomationId(other, "CopyMcp");
            other.FontSize = 11;
            body.Children.Add(clients);
            body.Children.Add(inUse);
            body.Children.Add(other);
            body.Children.Add(lists);
            body.Children.Add(feedback);
            paintBridge = Paint;
            Paint();
            ShowDialog(DialogCard("本地服务", I18n.T("连接这台电脑上的 Agent、代码目录与协作平台"), body, new[] { sync, pair }, 560), () => { if (pending) return false; paintBridge = null; return true; }, light: true);
        }
    }
}
