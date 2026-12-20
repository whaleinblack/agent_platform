using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using AgentDesk.Controls;
using AgentDesk.Core;
using AgentDesk.Views;

namespace AgentDesk
{
    // Port of public/app.js: one single-flight sync loop (every 2 s), keyed list updates and the same texts.
    public partial class MainWindow : Window
    {
        static readonly Dictionary<string, string> StatusNames = new Dictionary<string, string> { ["working"] = "工作中", ["waiting"] = "等待中", ["completed"] = "已完成", ["idle"] = "已空闲", ["failed"] = "失败", ["cancelled"] = "已取消", ["timed_out"] = "已超时" };
        static readonly Dictionary<string, string> EventNames = new Dictionary<string, string> { ["project.created"] = "项目已创建", ["agent.joined"] = "Agent 已加入", ["agent.updated"] = "会话已更新", ["message.sent"] = "消息已发送", ["note.posted"] = "公告已发布", ["project.updated"] = "项目设置已更新", ["project.deleted"] = "项目已归档", ["rules.updated"] = "规则已更新", ["rules.confirmed"] = "规则已确认", ["rules.granted"] = "已授予规则修改授权", ["rules.grantRevoked"] = "已撤销规则修改授权", ["agent.linked"] = "Agent 已关联电脑", ["agent.unlinked"] = "Agent 已取消关联", ["workspace.updated"] = "代码工作区已更新", ["message.reacted"] = "表情回应已更新" };
        static readonly Dictionary<string, string> SignalNames = new Dictionary<string, string> { ["green"] = "开发中", ["yellow"] = "等待用户判断或暂停", ["red"] = "有报警需要处理", ["off"] = "无 Agent 工作" };
        public static readonly Dictionary<string, string> RoleNames = new Dictionary<string, string> { ["owner"] = "所有者", ["admin"] = "管理", ["editor"] = "开发", ["viewer"] = "查看" };
        static readonly string[] Rights = { "read", "edit", "manage", "delete", "manageMembers", "manageRules", "issueAgents" };

        public readonly Api Api;
        List<Dictionary<string, object>> projects = new List<Dictionary<string, object>>();
        readonly Dictionary<string, Dictionary<string, object>> snapshots = new Dictionary<string, Dictionary<string, object>>();
        readonly Dictionary<string, (string recipient, string text, bool schedule, string feedback, string tone)> messageDrafts = new Dictionary<string, (string, string, bool, string, string)>();
        readonly Dictionary<string, bool> weekOpen = new Dictionary<string, bool>();
        bool projectsLoaded, busy, queued, signInRequired, messagePending, screenshotTaken, loginPending;
        string selectedId = "", selectedSession = "", tab = "agents", syncError = "", accountCode = "";
        Dictionary<string, object> accountUser;
        DateTime? lastSync;
        readonly DispatcherTimer timer = new DispatcherTimer();
        readonly ObservableCollection<ProjectItem> projectItems = new ObservableCollection<ProjectItem>();
        readonly ObservableCollection<AgentRow> agentRows = new ObservableCollection<AgentRow>();
        readonly ObservableCollection<NoteWeek> noteWeeks = new ObservableCollection<NoteWeek>();
        readonly ObservableCollection<EventItem> eventItems = new ObservableCollection<EventItem>();

        public MainWindow(string baseUrl, string devCookie)
        {
            InitializeComponent();
            InitializeShell();
            Api = new Api(baseUrl, devCookie);
            Api.SignInRequired += (s, e) => { Api.ForgetSession(); RequireSignIn(); };
            ProjectList.ItemsSource = projectItems;
            AgentRows.ItemsSource = agentRows;
            AgentTiles.ItemsSource = agentRows;
            NoteWeeks.ItemsSource = noteWeeks;
            InitializeChat();
            EventList.ItemsSource = eventItems;
            timer.Tick += (s, e) => { timer.Stop(); _ = Sync(); };
            SourceInitialized += (s, e) => Theme.StyleTitleBar(this);
            Activated += (s, e) => RequestSync();
            I18n.Changed += (s, e) => { Render(); RenderBridge(); };
            Theme.Changed += (s, e) => { RenderThemeControl(); RenderPanels(); };
            SelectByTag(ThemeSelect, Theme.Mode);
            SelectByTag(LanguageSelect, I18n.Language);
            RenderThemeControl();
            InitializePanels();
            RenderSpeech();
            IsVisibleChanged += (s, e) => { if (!IsVisible) DropSpeech(); };
            ApplyTab();
            InitializeBridge();
            Render();
            // Start syncing even when launched hidden in the tray (the window may never load).
            Dispatcher.BeginInvoke(new Action(() => _ = Sync()), DispatcherPriority.Loaded);
        }

        // ---------- data access ----------
        Dictionary<string, object> Snapshot() => snapshots.TryGetValue(selectedId, out var data) ? data : null;
        Dictionary<string, object> SelectedProject() => projects.FirstOrDefault(p => J.Str(p, "id") == selectedId) ?? J.Obj(Snapshot(), "project");
        static bool Active(object agent) => J.Str(agent, "status") is var status && (status == "working" || status == "waiting");
        static bool Matches(string query, params string[] values) => string.Join("\n", values).IndexOf(query.Trim(), StringComparison.OrdinalIgnoreCase) >= 0;
        public Dictionary<string, bool> Access(Dictionary<string, object> project = null)
        {
            var granted = J.Obj(project ?? SelectedProject(), "permissions");
            return Rights.ToDictionary(key => key, key => J.Bool(granted, key));
        }
        static IEnumerable<Dictionary<string, object>> Newest(IEnumerable<Dictionary<string, object>> items, string field = "createdAt") =>
            items.Reverse().OrderByDescending(item => J.Time(item, field) ?? DateTime.MinValue);
        public static string CleanError(Exception error)
        {
            if (error is ApiError api)
            {
                if (api.Code == "PROJECT_PERMISSION_REQUIRED") return I18n.T("你在此项目中没有该权限。");
                if (api.Code == "IDENTITY_UNAVAILABLE") return I18n.T("账户服务暂时不可用，请稍后重试。");
                return I18n.T(api.Source ?? "请求失败，请稍后重试。");
            }
            return I18n.T("请求失败，请稍后重试。");
        }

        // ---------- sync ----------
        void RequireSignIn()
        {
            DropSpeech();
            timer.Stop();
            queued = false;
            Api.Token = "";
            Api.Generation++;
            signInRequired = true;
            syncError = "";
            projects = new List<Dictionary<string, object>>();
            projectsLoaded = false;
            snapshots.Clear();
            selectedId = selectedSession = "";
            CloseDialog(true);
            Render();
        }

        async Task Bootstrap()
        {
            // A failed session check is a connection error, not a sign-out; only an explicit answer signs out.
            var signIns = Api.SignIns;
            var session = await Api.Send("/api/auth/session");
            // WPF runs each continuation separately, so a sign-in can complete between the answer and this line.
            if (signIns != Api.SignIns) throw new ApiError("登录状态已变化，请重试。", 0) { Stale = true };
            var authenticated = J.Bool(session, "authenticated");
            accountUser = authenticated ? J.Obj(session, "user") : null;
            accountCode = authenticated ? "" : J.Str(session, "code");
            // No session, or an expired one: forget it. A denied account keeps its session so it can switch or change password.
            if (!authenticated && accountCode == "") Api.ForgetSession();
            if (!authenticated) { RequireSignIn(); throw new ApiError("需要登录", 401, "", true); }
            var result = await Api.Send("/api/bootstrap");
            if (J.Obj(result, "user") is Dictionary<string, object> user) accountUser = user;
            var token = J.Str(result, "token");
            if (token == "") throw new ApiError("服务未返回管理员凭据。", 0);
            Api.Token = token;
            Api.Generation++;
            signInRequired = false;
            Api.PersistSession();
            if (!projectsLoaded && J.Obj(result, "snapshot") is Dictionary<string, object> snapshot && J.Get(snapshot, "projects") is object[])
            {
                projects = J.Objs(snapshot, "projects").ToList();
                projectsLoaded = true;
                if (selectedId == "" && projects.Count > 0) SelectProject(J.Str(projects[0], "id"), false);
                Render();
            }
        }

        public void RequestSync() { timer.Stop(); _ = Sync(); }

        async Task Sync()
        {
            if (busy) { queued = true; return; }
            timer.Stop();
            busy = true;
            var signIns = Api.SignIns;
            RenderConnection();
            try
            {
                if (Api.Token == "") await Bootstrap();
                var list = await Api.Send("/api/projects");
                if (!(J.Get(list, "projects") is object[])) throw new ApiError("项目列表格式无效。", 0);
                projects = J.Objs(list, "projects").ToList();
                projectRequests = J.Objs(list, "projectRequests").ToList();
                TakeMentions(list);
                TakeRelease(list);
                projectsLoaded = true;
                if (selectedId == "" || !projects.Any(p => J.Str(p, "id") == selectedId)) SelectProject(projects.Count > 0 ? J.Str(projects[0], "id") : "", false);
                Render();
                var projectId = selectedId;
                if (projectId != "")
                {
                    var data = await Api.Send("/api/projects/" + Uri.EscapeDataString(projectId));
                    if (J.Str(J.Obj(data, "project"), "id") != projectId || !new[] { "agents", "messages", "notes", "events" }.All(key => J.Get(data, key) is object[]))
                        throw new ApiError("项目快照格式无效。", 0);
                    snapshots[projectId] = data;
                }
                syncError = "";
                lastSync = DateTime.UtcNow;
                await CheckCapabilities();
            }
            catch (ApiError error)
            {
                if (error.Stale || signIns != Api.SignIns) { }
                else if (error.SignInRequired) RequireSignIn();
                else
                {
                    syncError = CleanError(error);
                    if (error.Status == 403) Api.Token = "";
                }
            }
            finally
            {
                busy = false;
                Render();
                NotifySignals();
                ShowProjectRequest();
                var delay = queued ? 0 : 2000;
                queued = false;
                if (!signInRequired) { timer.Interval = TimeSpan.FromMilliseconds(Math.Max(1, delay)); timer.Start(); }
                TakeScreenshotIfRequested();
            }
        }

        // ---------- selection ----------
        void SaveMessageDraft()
        {
            if (selectedId == "") return;
            SaveRecipients();
            messageDrafts[selectedId] = ("", MessageText.Text, false, MessageFeedback.Text, (string)MessageFeedback.Tag ?? "");
        }
        void LoadMessageDraft()
        {
            messageDrafts.TryGetValue(selectedId, out var draft);
            MessageText.Text = draft.text ?? "";
            LoadRecipients();
            ShowFiles();
            SetQuote(quoteDrafts.TryGetValue(selectedId, out var quote) && quote != "" ? MessageById(quote) : null);
            Feedback(MessageFeedback, draft.feedback ?? "", draft.tone ?? "", raw: true);
        }
        void SelectProject(string id, bool refresh = true)
        {
            if (selectedId == id) return;
            DropSpeech();
            SaveMessageDraft();
            selectedId = id;
            selectedSession = "";
            LoadMessageDraft();
            Render();
            if (refresh) RequestSync();
        }

        // ---------- rendering ----------
        void Render()
        {
            RenderProjects();
            RenderHeading();
            RenderAgents();
            RenderWorkspaces();
            RenderNotes();
            RenderMessages();
            RenderEvents();
            RenderConnection();
            RenderPanels();
        }

        partial void RenderPanels();

        void RenderConnection()
        {
            var connected = lastSync != null && syncError == "" && !signInRequired;
            ConnectionDot.Tone = signInRequired ? "owner-required" : syncError != "" ? "error" : connected ? "connected" : "";
            ConnectionText.Text = I18n.T(signInRequired ? "未登录" : syncError != "" ? "连接中断" : connected ? "已连接" : "正在连接");
            var spin = (RotateTransform)RefreshIcon.RenderTransform;
            if (busy && spin.HasAnimatedProperties == false) spin.BeginAnimation(RotateTransform.AngleProperty, new DoubleAnimation(0, 360, TimeSpan.FromSeconds(1.4)) { RepeatBehavior = RepeatBehavior.Forever });
            else if (!busy) spin.BeginAnimation(RotateTransform.AngleProperty, null);
            SyncError.Visibility = syncError != "" && !signInRequired ? Visibility.Visible : Visibility.Collapsed;
            SyncErrorText.Text = syncError != "" ? I18n.T("{error} 将自动重试。", "error", syncError) : "";
            LastSync.Text = signInRequired ? I18n.T("等待登录") : lastSync is DateTime time ? I18n.T("同步于 {time}", "time", Format.Time(time)) : I18n.T("尚未同步");
            var hasProject = selectedId != "" && Snapshot() != null;
            var rights = Access();
            var signedIn = Api.Token != "";
            MessageFields.IsEnabled = signedIn && hasProject && !messagePending && rights["edit"];
            SettingsButton.IsEnabled = signedIn && selectedId != "" && rights["manage"];
            SettingsButton.ToolTip = selectedId != "" && !rights["manage"] ? I18n.T("你在此项目中没有该权限。") : null;
            MembersButton.IsEnabled = DirsButton.IsEnabled = signedIn && selectedId != "" && rights["read"];
            NewProjectButton.IsEnabled = WelcomeNewProject.IsEnabled = signedIn;
            OpenNoteButton.IsEnabled = signedIn && hasProject && rights["edit"];
            RenderAccount();
        }

        // Project light (same rule as the web): the server's summary wins; otherwise only the selected project's live data.
        string ProjectSignal(Dictionary<string, object> project)
        {
            var summary = J.Str(J.Obj(project, "activity"), "signal");
            if (SignalNames.ContainsKey(summary)) return summary;
            var data = J.Str(project, "id") == selectedId ? Snapshot() : null;
            if (data == null) return "off";
            var now = DateTime.UtcNow;
            var agents = J.Objs(data, "agents").ToList();
            var live = agents.Where(Active).ToList();
            var recentFailure = agents.Any(a => (J.Str(a, "status") == "failed" || J.Str(a, "status") == "timed_out") && now - (J.Time(a, "endedAt") ?? DateTime.MinValue) < TimeSpan.FromMinutes(30));
            if (recentFailure || live.Any(a => J.Str(a, "attention") == "error" || (J.Time(a, "leaseExpiresAt") ?? DateTime.MaxValue) <= now)) return "red";
            if (live.Any(a => J.Str(a, "status") == "waiting" || J.Str(a, "attention") == "user" || J.Str(a, "attention") == "paused")) return "yellow";
            return live.Any(a => J.Str(a, "status") == "working") ? "green" : "off";
        }

        void RenderProjects()
        {
            var query = ProjectSearch.Text;
            var visible = projects.Where(p => Matches(query, J.Str(p, "name"), J.Str(p, "root"), J.Str(p, "description"))).ToList();
            ProjectCount.Text = projects.Count.ToString(CultureInfo.InvariantCulture);
            var items = visible.Select(p =>
            {
                var signal = ProjectSignal(p);
                var owner = J.Str(p, "ownerUsername");
                return new ProjectItem
                {
                    Id = J.Str(p, "id"), Name = J.Str(p, "name"), Signal = signal, Selected = J.Str(p, "id") == selectedId, Unread = UnreadIn(J.Str(p, "id")) is var unread && unread > 0 ? unread.ToString(CultureInfo.InvariantCulture) : "",
                    Subtitle = J.Str(p, "root") != "" ? J.Str(p, "root") : owner != "" ? I18n.T("所有者") + " · " + owner : "",
                    Tip = $"{J.Str(p, "name")}\n{J.Str(p, "root")}\n{I18n.T(SignalNames[signal])}".Replace("\n\n", "\n")
                };
            }).ToList();
            Collections.Reconcile(projectItems, items, (current, incoming) => current.CopyFrom(incoming));
            ProjectEmpty.Visibility = visible.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
            ProjectEmpty.Text = I18n.T(signInRequired && !projectsLoaded ? "登录后查看项目" : !projectsLoaded ? (syncError != "" ? "项目暂不可用" : "正在加载项目…") : projects.Count == 0 ? "暂无项目" : "没有匹配的项目");
        }

        // Signed in centrally but not allowed here: explain why instead of asking to sign in again.
        static readonly Dictionary<string, (string title, string text, string action)> AccessNotices = new Dictionary<string, (string, string, string)>
        {
            ["APP_ACCESS_REQUIRED"] = ("暂无 Agent 协调台使用权限", "你已登录 chufa.wang，但这个账号还没有开通 Agent 协调台。请联系管理员在用户管理中为你开通，或切换账号。", "切换账号"),
            ["PASSWORD_CHANGE_REQUIRED"] = ("需要先修改密码", "这个账号还在使用临时密码。请先在 chufa.wang 账户页修改密码，然后回到这里刷新。", "前往修改密码"),
            ["ACCOUNT_DISABLED"] = ("账号已停用", "这个 chufa.wang 账号已停用，无法使用 Agent 协调台。请联系管理员。", "切换账号")
        };

        void RenderHeading()
        {
            var project = SelectedProject();
            ProjectTitle.Text = project != null ? J.Str(project, "name") : I18n.T("选择项目");
            ProjectRoot.Text = J.Str(project, "root");
            ProjectRoot.Visibility = ProjectRoot.Text == "" ? Visibility.Collapsed : Visibility.Visible;
            ProjectDescription.Text = J.Str(project, "description");
            ProjectDescription.Visibility = ProjectDescription.Text == "" ? Visibility.Collapsed : Visibility.Visible;
            ProjectSettingsText.Text = project != null ? I18n.T("租约 {lease} · 空闲 {idle}", "lease", Format.Duration(J.Num(project, "leaseMs")), "idle", Format.Duration(J.Num(project, "idleMs"))) : "";
            var role = J.Str(project, "role");
            ProjectAccess.Text = project != null && role != "" ? I18n.T("所有者 {owner} · 你的角色：{role}", "owner", J.Str(project, "ownerUsername") is var owner && owner != "" ? owner : "—", "role", I18n.T(RoleNames.TryGetValue(role, out var name) ? name : role)) : "";
            ProjectAccess.Visibility = ProjectAccess.Text == "" ? Visibility.Collapsed : Visibility.Visible;
            foreach (var button in new[] { SettingsButton, DirsButton, MembersButton }) button.Visibility = project != null ? Visibility.Visible : Visibility.Collapsed;
            Workspace.Visibility = project != null ? Visibility.Visible : Visibility.Collapsed;
            Welcome.Visibility = project != null ? Visibility.Collapsed : Visibility.Visible;
            var denied = signInRequired && AccessNotices.TryGetValue(accountCode, out var notice) ? notice : default;
            WelcomeTitle.Text = I18n.T(denied.title ?? (signInRequired ? "登录 Agent 协调台" : syncError != "" && !projectsLoaded ? "工作区暂不可用" : !projectsLoaded ? "正在连接工作区" : "暂无项目"));
            WelcomeText.Text = I18n.T(denied.text ?? (signInRequired ? "使用 chufa.wang 账户登录后，查看你有权限的项目。" : syncError != "" && !projectsLoaded ? "请检查本地服务连接。" : !projectsLoaded ? "正在获取项目数据…" : "项目列表为空。"));
            WelcomeNewProject.Visibility = signInRequired ? Visibility.Collapsed : Visibility.Visible;
            WelcomeLogin.Visibility = signInRequired && denied.title != null ? Visibility.Visible : Visibility.Collapsed;
            WelcomeLoginText.Text = I18n.T(denied.action ?? "");
            SignInForm.Visibility = signInRequired && denied.title == null ? Visibility.Visible : Visibility.Collapsed;
        }

        static string Lease(Dictionary<string, object> agent)
        {
            if (!Active(agent)) return I18n.T("已结束");
            if (!(J.Time(agent, "leaseExpiresAt") is DateTime time)) return I18n.T("租约未记录");
            var seconds = (int)Math.Ceiling((time - DateTime.UtcNow).TotalSeconds);
            return seconds <= 0 ? I18n.T("租约已过期") : I18n.T("租约剩余 {n} 秒", "n", seconds);
        }
        static string Progress(Dictionary<string, object> agent) =>
            J.Num(agent, "progress") is double value ? value.ToString(CultureInfo.InvariantCulture) + "%" : J.Str(agent, "progress") is var text && text != "" ? text : I18n.T("未更新");
        static string Origin(Dictionary<string, object> agent)
        {
            var user = J.Str(agent, "userDisplayName") is var display && display != "" ? display : J.Str(agent, "username");
            var device = J.Str(agent, "deviceName");
            return user == "" && device == "" ? "" : I18n.T("用户 {user} · 电脑 {device}", "user", user == "" ? "—" : user, "device", device == "" ? "—" : device);
        }
        internal static string StatusName(string status) => I18n.T(StatusNames.TryGetValue(status, out var name) ? name : status == "" ? "未知状态" : status);

        // One entry per agent: its sessions, the live (or latest) one, its computer link and whether it left the project.
        sealed class RosterEntry { public string AgentId; public List<Dictionary<string, object>> Sessions; public Dictionary<string, object> Latest, Link, Departed; public bool Live; public int Subagents; }
        List<RosterEntry> Roster(Dictionary<string, object> data)
        {
            var links = J.Objs(data, "agentLinks").GroupBy(l => J.Str(l, "agentId")).ToDictionary(g => g.Key, g => g.First());
            var departed = J.Objs(J.Obj(data, "project"), "departed").GroupBy(d => J.Str(d, "agentId")).ToDictionary(g => g.Key, g => g.Last());
            // Subagents are not listed: they count under their parent.
            var children = J.Objs(data, "agents").Where(a => J.Str(a, "parentAgentId") != "").ToList();
            return J.Objs(data, "agents").Where(a => J.Str(a, "parentAgentId") == "").OrderBy(a => J.Time(a, "joinedAt") ?? DateTime.MinValue).GroupBy(a => J.Str(a, "agentId")).Select(g =>
            {
                var sessions = g.ToList();
                var live = sessions.LastOrDefault(Active);
                var latest = live ?? sessions.Last();
                departed.TryGetValue(g.Key, out var gone);
                links.TryGetValue(g.Key, out var link);
                var subagents = live == null ? 0 : Math.Max((int)(J.Num(live, "subagents") ?? 0), children.Count(c => J.Str(c, "parentSessionId") == J.Str(live, "id") && Active(c)));
                return new RosterEntry { AgentId = g.Key, Sessions = sessions, Latest = latest, Live = live != null, Link = link, Subagents = subagents, Departed = live == null && gone != null && (J.Time(gone, "at") ?? DateTime.MinValue) >= (J.Time(latest, "joinedAt") ?? DateTime.MinValue) ? gone : null };
            }).ToList();
        }
        // Local: runs through a computer's local service; cloud: joined through the hosted MCP endpoint (no computer is linked).
        (bool local, bool cloud, bool wakes) WhereOf(Dictionary<string, object> data, RosterEntry entry)
        {
            var localDevices = new HashSet<string>(J.Objs(data, "agentLinks").Select(l => J.Str(l, "deviceId")));
            var local = entry.Link != null || localDevices.Contains(J.Str(entry.Latest, "deviceId"));
            return (local, !local && J.Str(entry.Latest, "deviceId") != "", entry.Link != null && J.Str(entry.Link, "wake") == "command" && J.Get(entry.Link, "online") is bool on && on);
        }
        string WhereText(Dictionary<string, object> data, RosterEntry entry)
        {
            var (local, cloud, wakes) = WhereOf(data, entry);
            return string.Join(" · ", new[] { entry.Live ? I18n.T("在线") : "", local ? I18n.T("本地") : "", cloud ? I18n.T("远程") : "", wakes ? I18n.T("可唤醒") : "", entry.Departed != null ? I18n.T("已退出项目") : "" }.Where(s => s != ""));
        }
        // Person · computer · client · local or cloud.
        string OwnerText(Dictionary<string, object> data, RosterEntry entry, string client)
        {
            var (local, cloud, _) = WhereOf(data, entry);
            var user = J.Str(entry.Latest, "userDisplayName") is var name && name != "" ? name : J.Str(entry.Latest, "username") is var login && login != "" ? login : J.Str(entry.Link, "username");
            var device = J.Str(entry.Latest, "deviceName") is var pc && pc != "" ? pc : J.Str(entry.Link, "deviceName");
            return string.Join(" · ", new[] { user, device, client, cloud ? I18n.T("远程") : local ? I18n.T("本地") : "" }.Where(s => s != ""));
        }
        // Active: working and reported something in the last five minutes; idle: live but quiet; offline: no session.
        static string ActivityOf(RosterEntry entry) => !entry.Live ? "offline" : J.Str(entry.Latest, "status") == "working" && DateTime.UtcNow - (J.Time(entry.Latest, "lastActivityAt") ?? J.Time(entry.Latest, "joinedAt") ?? DateTime.MinValue) < TimeSpan.FromMinutes(5) ? "active" : "idle";
        void OnAgentLayout(object sender, RoutedEventArgs e)
        {
            App.Settings.AgentLayout = (string)((FrameworkElement)sender).Tag == "grid" ? "grid" : "list";
            App.Settings.Save();
            RenderAgents();
        }
        static IEnumerable<(string model, string effort, DateTime? at)> ModelHistory(RosterEntry entry)
        {
            var items = new List<(string model, string effort, DateTime? at)>();
            foreach (var session in entry.Sessions)
            {
                var declared = J.Objs(session, "models").Select(m => (J.Str(m, "model"), J.Str(m, "effort"), J.Time(m, "at"))).ToList();
                if (declared.Count == 0 && J.Str(session, "model") != "") declared.Add((J.Str(session, "model"), J.Str(session, "effort"), J.Time(session, "joinedAt")));
                foreach (var item in declared) if (items.Count == 0 || items[items.Count - 1].model != item.Item1 || items[items.Count - 1].effort != item.Item2) items.Add(item);
            }
            items.Reverse();
            return items;
        }
        bool CanDepart(RosterEntry entry) => Access()["manage"] || accountUser != null && new[] { J.Str(entry.Latest, "username"), J.Str(entry.Link, "username") }.Contains(J.Str(accountUser, "username"));
        void RenderAgents()
        {
            var data = Snapshot();
            var agents = J.Objs(data, "agents").Where(a => J.Str(a, "parentAgentId") == "").ToList();
            var roster = Roster(data);
            var query = AgentSearch.Text;
            var grid = App.Settings.AgentLayout == "grid";
            var visible = roster.Where(e => (ShowHistory.IsChecked == true || e.Departed == null) && Matches(query, e.AgentId, Person(e.AgentId).Name, J.Str(e.Latest, "task"), J.Str(e.Latest, "progress"), J.Str(e.Latest, "model"), J.Str(e.Latest, "id"), string.Join("\n", J.Strs(e.Latest, "files")), J.Str(e.Latest, "userDisplayName"), J.Str(e.Latest, "username"), J.Str(e.Latest, "deviceName")))
                .OrderByDescending(e => e.Live).ThenByDescending(e => J.Time(e.Latest, "lastActivityAt") ?? J.Time(e.Latest, "joinedAt") ?? DateTime.MinValue).ToList();
            StatWorking.Text = agents.Count(a => J.Str(a, "status") == "working").ToString(CultureInfo.InvariantCulture);
            StatWaiting.Text = agents.Count(a => J.Str(a, "status") == "waiting").ToString(CultureInfo.InvariantCulture);
            var conflicts = agents.Count(a => Active(a) && J.Arr(a, "conflicts").Any());
            StatConflicts.Text = conflicts.ToString(CultureInfo.InvariantCulture);
            StatConflicts.SetResourceReference(TextBlock.ForegroundProperty, conflicts > 0 ? "B.Danger" : "B.Text");
            StatTotal.Text = agents.Count.ToString(CultureInfo.InvariantCulture);
            AgentsCount.Text = roster.Count(e => e.Live).ToString(CultureInfo.InvariantCulture);
            var rows = visible.Select(e =>
            {
                var a = e.Latest;
                var who = Person(e.AgentId);
                var conflictCount = J.Arr(a, "conflicts").Count();
                var expired = Active(a) && J.Time(a, "leaseExpiresAt") is DateTime lease && lease <= DateTime.UtcNow;
                var model = J.Str(a, "model");
                var kind = J.Str(e.Link, "runtime") is var runtime && runtime != "" ? runtime : who.Kind;
                var wakes = WhereOf(data, e).wakes;
                var activity = ActivityOf(e);
                return new AgentRow
                {
                    Id = J.Str(a, "id"), AgentId = e.AgentId, Who = who, Task = J.Str(a, "task"), Origin = Origin(a), Status = e.Departed != null ? "idle" : J.Str(a, "status"), StatusName = e.Departed != null ? I18n.T("已退出项目") : StatusName(J.Str(a, "status")),
                    Progress = e.Live && J.Str(a, "progress") != "" ? Progress(a) : "", Files = J.Arr(a, "files").Count().ToString(CultureInfo.InvariantCulture), Claims = I18n.T("申领 {n}", "n", J.Arr(a, "claimedFiles").Count()) + " · " + Format.Relative(J.Time(a, "lastActivityAt") ?? J.Time(a, "lastHeartbeatAt")),
                    Owner = OwnerText(data, e, Identities.ClientName(kind)), Wakes = wakes, WakeText = e.Departed != null ? "" : I18n.T(wakes ? "可唤醒" : "不可唤醒"), WakeTip = I18n.T(wakes ? "其他人可以唤醒它的对话" : "它的电脑离线，或没有开启唤醒"),
                    Activity = activity, ActivityName = I18n.T(activity == "active" ? "活跃" : activity == "idle" ? "空闲" : "离线或未知"), Subagents = e.Subagents > 0 ? I18n.T("子代理 {n}", "n", e.Subagents) : "",
                    Conflicts = conflictCount > 0 ? I18n.T("{n} 处冲突", "n", conflictCount) : "", Heartbeat = Format.Relative(J.Time(a, "lastHeartbeatAt")), HeartbeatTip = Format.Date(J.Time(a, "lastHeartbeatAt")),
                    Lease = Lease(a), Expired = expired, Active = e.Live, Selected = J.Str(a, "id") == selectedSession, CancelTip = I18n.T("终止 {agent} 的会话", "agent", who.Name),
                    Where = WhereText(data, e), ModelName = model != "" ? Identities.ModelLabel(model) : I18n.T("未申报模型"), ModelCode = model != "" && Identities.ModelLabel(model) != model ? model : "",
                    Effort = J.Str(a, "effort"),
                    Client = Identities.ClientName(kind) is var client && client != "" ? I18n.T("客户端：{name}", "name", client) : "",
                    HistoryTip = I18n.T("{agent} 的模型历史", "agent", who.Name), LeaveTip = I18n.T("让 {agent} 退出项目", "agent", who.Name), CanLeave = e.Departed == null && CanDepart(e)
                };
            }).ToList();
            Collections.Reconcile(agentRows, rows, (current, incoming) => current.CopyFrom(incoming));
            AgentListView.IsChecked = !grid; AgentGridView.IsChecked = grid;
            AgentTiles.Visibility = grid && visible.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            AgentTable.Visibility = !grid || visible.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            AgentTableHead.Visibility = AgentRows.Visibility = grid ? Visibility.Collapsed : Visibility.Visible;
            AgentEmpty.Visibility = visible.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
            AgentEmpty.Text = I18n.T(data == null ? (syncError != "" ? "会话暂不可用，正在重试…" : "正在加载会话…") : query.Trim() != "" ? "没有匹配的 Agent" : "暂无 Agent");
            var selected = agents.FirstOrDefault(a => J.Str(a, "id") == selectedSession);
            if (selected == null) selectedSession = "";
            SessionDetail.Visibility = selected != null ? Visibility.Visible : Visibility.Collapsed;
            if (selected != null) SessionDetail.Content = DetailView.Build(selected, Person, StatusName(J.Str(selected, "status")), Origin(selected), Progress(selected), CloseDetail, MyDevice() is var here && here != "" && J.Str(selected, "deviceId") == here ? QuietButton(J.Str(selected, "agentId")) : null);
        }
        void OnModelHistory(object sender, RoutedEventArgs e) => ShowModelHistory((string)((FrameworkElement)sender).Tag);
        void ShowModelHistory(string agentId)
        {
            var entry = Roster(Snapshot()).FirstOrDefault(r => r.AgentId == agentId);
            if (entry == null) return;
            var body = new StackPanel();
            var items = ModelHistory(entry).ToList();
            if (items.Count == 0) body.Children.Add(Ui.Text(I18n.T("没有申报过模型"), 13, "B.Muted"));
            foreach (var (model, effort, at) in items)
                body.Children.Add(Ui.Text(Format.Date(at) + "    " + Identities.ModelLabel(model) + (Identities.ModelLabel(model) != model ? "  (" + model + ")" : "") + (effort != "" ? " · " + I18n.T("思考强度 {effort}", "effort", effort) : ""), 13, "B.Text", margin: new Thickness(0, 0, 0, 8)));
            var close = Ui.Button("SecondaryButton", "关闭", click: (s, a) => CloseDialog());
            ShowDialog(DialogCard(I18n.T("{agent} 的模型历史", "agent", Person(agentId).Name), "", body, new[] { close }), () => true, close);
        }
        void OnDepartAgent(object sender, RoutedEventArgs e)
        {
            var agentId = (string)((FrameworkElement)sender).Tag;
            var projectId = selectedId;
            var feedback = Ui.Feedback();
            var body = new StackPanel { Children = { Ui.Text(I18n.T("让 {agent} 退出“{project}”？它的会话会结束，不再被唤醒，也不再列在这里。之后它重新登记就会回来。", "agent", Person(agentId).Name, "project", J.Str(SelectedProject(), "name")), 13, "B.Text2"), feedback } };
            var pending = false;
            var confirm = Ui.Button("DangerButton", "让它退出", "log-out");
            confirm.Click += async (s, a) =>
            {
                if (pending) return;
                pending = true; confirm.IsEnabled = false;
                try { await Api.Send($"/api/projects/{Uri.EscapeDataString(projectId)}/agents/{Uri.EscapeDataString(agentId)}/leave", "POST", new Dictionary<string, object>()); pending = false; CloseDialog(true); RequestSync(); }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { pending = false; confirm.IsEnabled = true; }
            };
            var keep = Ui.Button("SecondaryButton", "保留", click: (s, a) => CloseDialog());
            ShowDialog(DialogCard("让 Agent 退出项目", "", body, new[] { keep, confirm }), () => !pending, keep);
        }

        void CloseDetail() { selectedSession = ""; RenderAgents(); }

        static readonly TimeZoneInfo Tokyo = TimeZoneInfo.FindSystemTimeZoneById("Tokyo Standard Time");
        void RenderNotes()
        {
            var data = Snapshot();
            var notes = Newest(J.Objs(data, "notes")).ToList();
            var query = NoteSearch.Text;
            var visible = notes.Where(n => Matches(query, J.Str(n, "title"), J.Str(n, "text"), string.Join("\n", J.Strs(n, "tags")), J.Str(n, "authorAgentId"))).ToList();
            NotesCount.Text = notes.Count.ToString(CultureInfo.InvariantCulture);
            // Lists of tabs that are not shown wait until their tab is opened (ApplyTab).
            if (tab != "board") return;
            var groups = new List<NoteWeek>();
            var search = query.Trim().ToLowerInvariant();
            foreach (var note in visible)
            {
                string id, label;
                if (J.Time(note, "createdAt") is DateTime created)
                {
                    // Monday–Sunday weeks in Japan time, matching the web board.
                    var local = TimeZoneInfo.ConvertTimeFromUtc(created, Tokyo).Date;
                    var monday = local.AddDays(-(((int)local.DayOfWeek + 6) % 7));
                    id = monday.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
                    label = $"{id} ～ {monday.AddDays(6).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)}";
                }
                else { id = "undated"; label = I18n.T("日期未知"); }
                var week = groups.FirstOrDefault(g => g.Key == id) ?? new NoteWeek { Key = id, Id = selectedId + ":" + id, Label = label };
                if (!groups.Contains(week)) groups.Add(week);
                var time = J.Time(note, "createdAt") is DateTime at ? TimeZoneInfo.ConvertTimeFromUtc(at, Tokyo).ToString("yyyy/MM/dd HH:mm", CultureInfo.InvariantCulture) : I18n.T("未知时间");
                week.Notes.Add(new NoteItem { Id = J.Str(note, "id"), Title = J.Str(note, "title"), Author = Person(J.Str(note, "authorAgentId")).Name, Time = time, Text = J.Str(note, "text"), Tags = new ValueList<string>(J.Strs(note, "tags")) });
            }
            groups = groups.OrderBy(g => g.Key == "undated").ThenByDescending(g => g.Key, StringComparer.Ordinal).ToList();
            foreach (var week in groups)
            {
                week.Count = I18n.T("{n} 条公告", "n", week.Notes.Count);
                var openKey = week.Key + "\u0000" + search;
                week.Open = weekOpen.TryGetValue(openKey, out var open) ? open : search != "" || week == groups[0];
            }
            Collections.Reconcile(noteWeeks, groups, (current, incoming) =>
            {
                current.Label = incoming.Label;
                current.Count = incoming.Count;
                current.Open = incoming.Open;
                Collections.Reconcile(current.Notes, incoming.Notes, (note, fresh) => note.CopyFrom(fresh));
            });
            NoteEmpty.Visibility = visible.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
            NoteEmpty.Text = I18n.T(data == null ? "正在加载公告…" : query.Trim() != "" ? "没有匹配的公告" : "暂无公告");
        }

        static readonly System.Text.RegularExpressions.Regex Secret = new System.Text.RegularExpressions.Regex("token|authorization|password|secret|credential", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        static object Redact(object value) => value switch
        {
            Dictionary<string, object> map => map.ToDictionary(pair => pair.Key, pair => Secret.IsMatch(pair.Key) ? I18n.T("[已隐藏]") : Redact(pair.Value)),
            object[] items => items.Select(Redact).ToArray(),
            _ => value
        };
        static string Pretty(object value) => PrettyJson.Format(Json.Write(Redact(value)));
        void RenderEvents()
        {
            if (tab != "events") return;
            var data = Snapshot();
            var query = EventSearch.Text;
            string Name(Dictionary<string, object> e) => J.Str(e, "type") == "agent.left"
                ? I18n.T("会话状态：{status}", "status", I18n.T(StatusNames.TryGetValue(J.Str(J.Obj(e, "data"), "status"), out var s) ? s : "已结束"))
                : I18n.T(EventNames.TryGetValue(J.Str(e, "type"), out var name) ? name : J.Str(e, "type"));
            var items = Newest(J.Objs(data, "events"), "at").Select(e =>
            {
                var detail = J.Obj(e, "data");
                var subject = new[] { J.Str(detail, "agentId") is var subjectId && subjectId != "" ? Person(subjectId).Name : "", J.Str(detail, "title"), J.Str(detail, "name") }.FirstOrDefault(v => v != "") ?? "";
                var type = J.Str(e, "type");
                return new EventItem { Id = J.Str(e, "id") is var id && id != "" ? id : J.Str(e, "at") + type, Title = Name(e) + (subject != "" ? " · " + subject : ""), Time = Format.Date(J.Time(e, "at")), Details = Pretty(J.Get(e, "data")), Icon = type == "message.sent" ? "message-square" : type == "note.posted" ? "pin" : "activity" };
            }).Where(e => Matches(query, e.Title, e.Details)).GroupBy(e => e.Id).Select(g => g.First()).ToList();
            Collections.Reconcile(eventItems, items, (current, incoming) => current.CopyFrom(incoming));
            EventCard.Visibility = items.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            EventEmpty.Visibility = items.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
            EventEmpty.Text = I18n.T(data == null ? "正在加载活动…" : query.Trim() != "" ? "没有匹配的活动" : "暂无活动");
        }

        void RenderAccount()
        {
            var name = J.Str(accountUser, "username");
            AccountButton.Visibility = accountUser != null && !signInRequired ? Visibility.Visible : Visibility.Collapsed;
            AccountName.Text = name;
            AccountAvatar.Text = name.Length > 0 ? name.Substring(0, 1).ToUpperInvariant() : "";
            AccountMenuHeader.Header = name + (J.Str(accountUser, "role") is var role && role != "" ? "\n" + I18n.T("全站角色：{role}", "role", role) : "");
            RenderBrand();
        }

        void RenderThemeControl()
        {
            var title = $"{I18n.T(Theme.Mode == "system" ? "跟随系统" : "主题")} · {I18n.T(Theme.Resolved == "dark" ? "深色" : "浅色")}";
            ThemeSelect.ToolTip = title;
            AmbientWarm.Visibility = Theme.Resolved == "dark" ? Visibility.Visible : Visibility.Collapsed;
        }

        // ---------- feedback helpers ----------
        public static void Feedback(TextBlock target, string text, string tone = "", bool raw = false)
        {
            target.Text = raw ? text : I18n.T(text);
            target.Tag = tone;
            target.SetResourceReference(TextBlock.ForegroundProperty, tone == "error" ? "B.Danger" : tone == "success" ? "B.Mint" : "B.Muted");
        }
        static void SelectByTag(ComboBox box, string tag)
        {
            foreach (ComboBoxItem item in box.Items) if ((string)item.Tag == tag) { box.SelectedItem = item; return; }
        }

        // ---------- events ----------
        void OnProjectClick(object sender, RoutedEventArgs e) => SelectProject((string)((FrameworkElement)sender).Tag);
        void OnRefresh(object sender, RoutedEventArgs e) => RequestSync();
        void OnSearchChanged(object sender, TextChangedEventArgs e) { if (IsLoaded) { Render(); } }
        void OnFilterChanged(object sender, RoutedEventArgs e) { if (IsLoaded) Render(); }
        void OnTab(object sender, RoutedEventArgs e)
        {
            tab = (string)((FrameworkElement)sender).Tag;
            if (PanelAgents != null) ApplyTab();
        }
        void ApplyTab()
        {
            PanelAgents.Visibility = tab == "agents" ? Visibility.Visible : Visibility.Collapsed;
            PanelBoard.Visibility = tab == "board" ? Visibility.Visible : Visibility.Collapsed;
            PanelRoadmap.Visibility = tab == "roadmap" ? Visibility.Visible : Visibility.Collapsed;
            PanelRules.Visibility = tab == "rules" ? Visibility.Visible : Visibility.Collapsed;
            PanelMessages.Visibility = tab == "messages" ? Visibility.Visible : Visibility.Collapsed;
            PanelEvents.Visibility = tab == "events" ? Visibility.Visible : Visibility.Collapsed;
            // The selected tab's icon and count turn orange (.tabs [aria-selected="true"] svg / .count).
            foreach (RadioButton button in Tabs.Children)
            {
                var selected = (string)button.Tag == tab;
                if (!(button.Content is StackPanel content)) continue;
                foreach (var child in content.Children)
                {
                    if (child is Controls.Icon icon) { if (selected) icon.SetResourceReference(Controls.Icon.ForegroundProperty, "B.Orange"); else icon.ClearValue(Controls.Icon.ForegroundProperty); }
                    if (child is Border pill && pill.Child is TextBlock count)
                    {
                        pill.SetResourceReference(Border.BackgroundProperty, selected ? "B.OrangeSoft" : "B.Surface3");
                        count.SetResourceReference(TextBlock.ForegroundProperty, selected ? "B.Orange" : "B.Text2");
                    }
                }
            }
            PlaceComposer();
            if (tab == "board") RenderNotes();
            if (tab == "events") RenderEvents();
            RenderPanels();
        }
        // .workspace-header { flex-wrap: wrap }: keep at least ~320px for the title, otherwise move the actions below it.
        void OnHeaderSize(object sender, SizeChangedEventArgs e)
        {
            HeaderActions.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            var wrap = Header.ActualWidth - HeaderActions.DesiredSize.Width < 320;
            Grid.SetRow(HeaderActions, wrap ? 1 : 0);
            Grid.SetColumn(HeaderActions, wrap ? 0 : 1);
            Grid.SetColumnSpan(HeaderActions, wrap ? 2 : 1);
            HeaderActions.Margin = new Thickness(0, wrap ? 14 : 0, 0, 0);
        }

        public void SelectTab(string name)
        {
            foreach (RadioButton button in Tabs.Children) if ((string)button.Tag == name) button.IsChecked = true;
        }
        void OnSelectSession(object sender, RoutedEventArgs e)
        {
            var id = (string)((FrameworkElement)sender).Tag;
            selectedSession = selectedSession == id ? "" : id;
            RenderAgents();
        }
        void OnToggleWeek(object sender, RoutedEventArgs e)
        {
            var key = (string)((FrameworkElement)sender).Tag;
            var week = noteWeeks.FirstOrDefault(w => w.Key == key);
            if (week == null) return;
            week.Open = !week.Open;
            weekOpen[key + "\u0000" + NoteSearch.Text.Trim().ToLowerInvariant()] = week.Open;
        }
        void OnThemeChanged(object sender, SelectionChangedEventArgs e)
        {
            if (!IsLoaded || !(ThemeSelect.SelectedItem is ComboBoxItem item)) return;
            Theme.Apply((string)item.Tag);
            App.Settings.Theme = Theme.Mode;
            App.Settings.Save();
        }
        void OnLanguageChanged(object sender, SelectionChangedEventArgs e)
        {
            if (!IsLoaded || !(LanguageSelect.SelectedItem is ComboBoxItem item)) return;
            I18n.SetLanguage((string)item.Tag);
            App.Settings.Language = I18n.Language;
            App.Settings.Save();
            RenderSpeech();
            RenderThemeControl();
        }
        void OnAccountMenu(object sender, RoutedEventArgs e)
        {
            AccountMenu.PlacementTarget = AccountButton;
            AccountMenu.IsOpen = true;
        }

        async void OnSendMessage(object sender, RoutedEventArgs e)
        {
            await EndSpeech();
            var text = MessageText.Text.Trim();
            if (messagePending || Api.Token == "" || Snapshot() == null) return;
            var files = Files(selectedId).ToList();
            if (text == "" && files.Count == 0) { Feedback(MessageFeedback, "请填写此字段。", "error"); MessageText.Focus(); return; }
            var projectId = selectedId;
            SaveMessageDraft();
            messagePending = true;
            SendLabel.Text = I18n.T("发送中…");
            Feedback(MessageFeedback, "正在提交…");
            RenderConnection();
            try
            {
                // Nobody chosen: a notice to everyone. Everyone sits in the recipient field; the others are mentioned.
                var ask = asked.ToList();
                var all = Notified().Concat(ask).Distinct().ToList();
                if (all.Count == 0) all.Add("*");
                var to = all.Contains("*") ? "*" : all[0];
                var body = new Dictionary<string, object> { ["projectId"] = projectId, ["toAgentId"] = to, ["text"] = text, ["kind"] = ask.Count > 0 ? "schedule" : "message" };
                if (ask.Count > 0 && ask.Count < all.Count) body["requests"] = ask.ToArray();
                if (files.Count > 0) body["attachments"] = await FinishUploads(files);
                if (all.Where(id => id != to).ToArray() is var mentions && mentions.Length > 0) body["mentions"] = mentions;
                if (MyDevice() is var device && device != "") body["deviceId"] = device;
                if (quoted != null) body["replyTo"] = J.Str(quoted, "id");
                var result = await Api.Send("/api/messages", "POST", body);
                ClearRecipients(projectId);
                foreach (var file in files) Files(projectId).Remove(file);
                quoteDrafts.Remove(projectId);
                if (selectedId == projectId) SetQuote(null);
                if (J.Obj(result, "message") is Dictionary<string, object> message) AppendSnapshot(projectId, "messages", message);
                if (messageDrafts.TryGetValue(projectId, out var draft)) messageDrafts[projectId] = (draft.recipient, "", draft.schedule, I18n.T("消息已提交。"), "success");
                if (selectedId == projectId) { MessageText.Text = ""; Feedback(MessageFeedback, "消息已提交。", "success"); }
                RequestSync();
            }
            catch (ApiError error)
            {
                if (selectedId == projectId) Feedback(MessageFeedback, CleanError(error), "error", raw: true);
            }
            finally
            {
                messagePending = false;
                SendLabel.Text = I18n.T("发送");
                Render();
            }
        }

        public void AppendSnapshot(string projectId, string field, Dictionary<string, object> item)
        {
            if (!snapshots.TryGetValue(projectId, out var data) || !(J.Get(data, field) is object[] items)) return;
            var list = items.ToList();
            var index = list.FindIndex(entry => J.Str(entry, "id") == J.Str(item, "id"));
            if (index < 0) list.Add(item); else list[index] = item;
            // A new object, because participants are cached per snapshot.
            snapshots[projectId] = new Dictionary<string, object>(data) { [field] = list.ToArray() };
        }

        // Dialogs, account actions and project commands live in MainWindow.Dialogs.cs.

        // ---------- screenshot (checks) ----------
        void TakeScreenshotIfRequested()
        {
            if (screenshotTaken || !App.Options.TryGetValue("screenshot", out var path) || !projectsLoaded && !signInRequired) return;
            screenshotTaken = true;
            if (App.Options.TryGetValue("tab", out var name)) SelectTab(name);
            if (App.Options.TryGetValue("select-agent", out var agent))
            {
                selectedSession = J.Objs(Snapshot(), "agents").Where(a => J.Str(a, "agentId") == agent).Select(a => J.Str(a, "id")).FirstOrDefault() ?? "";
                RenderAgents();
            }
            if (App.Options.TryGetValue("dialog", out var dialog))
                switch (dialog)
                {
                    case "settings": OpenSettings(selectedId); break;
                    case "members": OpenMembers(selectedId); break;
                    case "devices": OpenDevices(); break;
                    case "dirs": OpenDirs(selectedId); break;
                    case "delete": OpenDeleteProject(selectedId); break;
                    case "new": OnNewProject(null, null); break;
                    case "note": OnOpenNote(null, null); break;
                    case "about": case "app-settings": OpenAppSettings(); break;
                    case "bridge": OpenBridge(); break;
                }
            var delay = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(App.Options.TryGetValue("screenshot-delay", out var wait) && int.TryParse(wait, out var milliseconds) ? milliseconds : dialog != null ? 1800 : 900) };
            delay.Tick += (s, e) =>
            {
                delay.Stop();
                var root = (FrameworkElement)Content;
                var dpi = VisualTreeHelper.GetDpi(this);
                var bitmap = new RenderTargetBitmap((int)(root.ActualWidth * dpi.DpiScaleX), (int)(root.ActualHeight * dpi.DpiScaleY), dpi.PixelsPerInchX, dpi.PixelsPerInchY, PixelFormats.Pbgra32);
                bitmap.Render(root);
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(bitmap));
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path)));
                using (var file = File.Create(path)) encoder.Save(file);
                Application.Current.Shutdown();
            };
            delay.Start();
        }
    }
}
