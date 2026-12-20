using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Effects;
using AgentDesk.Controls;
using AgentDesk.Core;
using AgentDesk.Views;

namespace AgentDesk
{
    // Project settings, deletion, members, my computers and per-computer folders (ports of the web dialogs).
    public partial class MainWindow
    {
        const string RevisionConflict = "Project settings changed. Reopen settings and retry.";
        static readonly Dictionary<string, string> MemberErrors = new Dictionary<string, string>
        {
            ["USER_NOT_FOUND"] = "找不到这个账号。请输入准确的登录用户名（昵称可能重名）。",
            ["APP_ACCESS_REQUIRED"] = "这个账号还没有开通 Agent 协调台使用权限，请先在 chufa.wang 用户管理中为其开通 agents 服务。",
            ["ACCOUNT_DISABLED"] = "这个账号已停用，无法加入项目。",
            ["PASSWORD_CHANGE_REQUIRED"] = "这个账号需要本人先登录 chufa.wang 修改临时密码，之后才能加入项目。",
            ["PROJECT_PERMISSION_REQUIRED"] = "你在此项目中的角色不能管理成员。",
            ["MEMBER_EXISTS"] = "这个用户已经是项目成员。",
            ["IDENTITY_UNAVAILABLE"] = "账户服务暂时不可用，请稍后重试。"
        };
        int ActiveCount(string id) => snapshots.TryGetValue(id, out var data) ? J.Objs(data, "agents").Count(Active) : 0;
        Dictionary<string, object> ProjectById(string id) => projects.FirstOrDefault(p => J.Str(p, "id") == id);

        async Task<Dictionary<string, object>> LatestProject(string id)
        {
            var result = await Api.Send("/api/projects");
            if (!(J.Get(result, "projects") is object[])) throw new ApiError("项目列表格式无效。", 0);
            projects = J.Objs(result, "projects").ToList();
            projectsLoaded = true;
            Render();
            return ProjectById(id);
        }

        // Themed replacement for window.confirm(), shown above any open dialog.
        public Task<bool> Confirm(string text, string confirmKey = "确认", bool danger = false)
        {
            var result = new TaskCompletionSource<bool>();
            var root = (Grid)Content;
            var layer = new Grid();
            var backdrop = new System.Windows.Shapes.Rectangle();
            backdrop.SetResourceReference(System.Windows.Shapes.Shape.FillProperty, "B.Backdrop");
            layer.Children.Add(backdrop);
            void Done(bool value) { root.Children.Remove(layer); result.TrySetResult(value); }
            var ok = Ui.Button(danger ? "SolidDangerButton" : "PrimaryButton", confirmKey, click: (s, e) => Done(true));
            var cancel = Ui.Button("SecondaryButton", "取消", click: (s, e) => Done(false));
            ok.Margin = new Thickness(9, 0, 0, 0);
            var actions = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 18, 0, 0), Children = { cancel, ok } };
            var card = new Border { Width = 420, CornerRadius = new CornerRadius(14), BorderThickness = new Thickness(1), Padding = new Thickness(22), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
                Child = new StackPanel { Children = { Ui.Text(text, 14, "B.Text"), actions } }, Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 48, ShadowDepth = 16, Direction = 270, Opacity = .5 } };
            card.SetResourceReference(Border.BackgroundProperty, "B.Surface");
            card.SetResourceReference(Border.BorderBrushProperty, "B.LineStrong");
            card.KeyDown += (s, e) => { if (e.Key == System.Windows.Input.Key.Escape) { e.Handled = true; Done(false); } };
            layer.Children.Add(card);
            root.Children.Add(layer);
            Dispatcher.BeginInvoke(new Action(() => cancel.Focus()), System.Windows.Threading.DispatcherPriority.Input);
            return result.Task;
        }

        // ---------- shared repository / page-address lists ----------
        sealed class ListEditor : StackPanel
        {
            readonly StackPanel rows = new StackPanel();
            readonly string placeholder, label;
            public event Action Changed;
            public ListEditor(string labelKey, string addKey, string placeholder, IEnumerable<Dictionary<string, object>> entries)
            {
                this.placeholder = placeholder;
                label = labelKey;
                Margin = new Thickness(0, 14, 0, 0);
                var head = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
                var add = Ui.Button("SecondaryButton", addKey, "plus", (s, e) => { AddRow(null).Children.OfType<TextBox>().First().Focus(); Changed?.Invoke(); }, true);
                DockPanel.SetDock(add, Dock.Right);
                head.Children.Add(add);
                head.Children.Add(Ui.Text(I18n.T(labelKey), 12, "B.Text2", FontWeights.SemiBold, new Thickness(0, 6, 0, 0)));
                Children.Add(head);
                Children.Add(rows);
                foreach (var entry in entries) AddRow(entry);
            }
            Grid AddRow(Dictionary<string, object> entry)
            {
                var row = new Grid { Margin = new Thickness(0, 0, 0, 6), Tag = J.Str(entry, "id") };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(3, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                var value = Ui.Field(placeholder, J.Str(entry, "value"), 2000);
                var note = Ui.Field("备注（可选）", J.Str(entry, "note"), 2000);
                value.MinHeight = note.MinHeight = 34;
                value.FontSize = note.FontSize = 13;
                value.Margin = new Thickness(0, 0, 6, 0);
                note.Margin = new Thickness(0, 0, 6, 0);
                value.TextChanged += (s, e) => Changed?.Invoke();
                note.TextChanged += (s, e) => Changed?.Invoke();
                var remove = Ui.IconButton("x", "删除此条", (s, e) => { rows.Children.Remove(row); Changed?.Invoke(); });
                Grid.SetColumn(note, 1);
                Grid.SetColumn(remove, 2);
                row.Children.Add(value);
                row.Children.Add(note);
                row.Children.Add(remove);
                rows.Children.Add(row);
                return row;
            }
            public object[] Read() => rows.Children.OfType<Grid>().Select(row =>
            {
                var boxes = row.Children.OfType<TextBox>().ToArray();
                var entry = new Dictionary<string, object>();
                if ((string)row.Tag != "") entry["id"] = row.Tag;
                entry["value"] = boxes[0].Text.Trim();
                entry["note"] = boxes[1].Text.Trim();
                return entry;
            }).Where(entry => (string)entry["value"] != "").Cast<object>().ToArray();
        }
        static IEnumerable<Dictionary<string, object>> LegacyList(Dictionary<string, object> project, string listKey, string scalarKey, string id) =>
            J.Get(project, listKey) is object[] ? J.Objs(project, listKey) : J.Str(project, scalarKey) is var scalar && scalar != "" ? new[] { new Dictionary<string, object> { ["id"] = id, ["value"] = scalar, ["note"] = "" } } : Enumerable.Empty<Dictionary<string, object>>();

        // ---------- settings ----------
        void OpenSettings(string id)
        {
            var project = ProjectById(id);
            if (project == null || Api.Token == "" || !Access(project)["manage"]) return;
            var target = project;
            var name = Ui.Field(value: J.Str(project, "name"), maxLength: 100);
            var description = Ui.Field("项目说明、约定或注意事项", J.Str(project, "description"), 2000, area: true, minHeight: 64);
            var repositories = new ListEditor("代码库", "添加代码库", "git@example.com:team/repo.git", LegacyList(project, "repositories", "repositoryPath", "legacy-repository"));
            var pages = new ListEditor("页面域名或 IP", "添加域名", "https://example.com/agents", LegacyList(project, "pageAddresses", "pageAddress", "legacy-page"));
            var avatars = new AvatarStylePicker(J.Str(project, "avatarStyle")) { IsEnabled = Supports("avatarStyles") };
            var feedback = Ui.Feedback();
            string Read() => Json.Write(new object[] { name.Text.Trim(), description.Text.Trim(), repositories.Read(), pages.Read(), avatars.Value });
            var baseline = Read();
            var pending = false;
            bool Dirty() => Read() != baseline;
            var save = Ui.Button("PrimaryButton", "保存设置", "check");
            var reload = Ui.Button("SecondaryButton", "载入最新设置", "refresh-cw");
            reload.Visibility = Visibility.Collapsed;
            var delete = Ui.Button("DangerButton", "删除项目", "trash-2", (s, e) => { if (!pending) OpenDeleteProject(id); });
            delete.IsEnabled = Access(project)["delete"];
            void Update() { save.IsEnabled = !pending && Api.Token != "" && Dirty(); reload.IsEnabled = !pending; }
            foreach (var box in new[] { name, description }) box.TextChanged += (s, e) => Update();
            repositories.Changed += Update;
            pages.Changed += Update;
            avatars.Changed += Update;
            var body = new StackPanel
            {
                Children = {
                    Ui.Section("基本信息", true), Ui.Label("项目名称"), name, Ui.LabelWithNote("备注", "可选"), description,
                    new Border { Height = 12 }, Ui.Section("Agent 头像"), avatars,
                    Ui.Text(I18n.T(avatars.IsEnabled ? "对项目所有成员生效。角色为社区同人作品，仅限非商业使用：设计 ZipZipPipe、甶丶、上善无形（CC BY-NC-SA 4.0）。" : "平台服务器更新后才能选择。"), 11, "B.Muted", margin: new Thickness(0, 8, 0, 0)),
                    new Border { Height = 12 }, Ui.Section("位置与地址"),
                    Ui.Text(I18n.T("本地目录按电脑分别设置，在“本地目录”中维护。代码库和页面域名对所有电脑共通。"), 12, "B.Muted", margin: new Thickness(0, 7, 0, 0)),
                    repositories, pages, feedback
                }
            };
            save.Click += async (s, e) =>
            {
                if (pending || !Required(feedback, name)) return;
                if (!Dirty()) { CloseDialog(true); return; }
                pending = true;
                reload.Visibility = Visibility.Collapsed;
                Ui.SetButtonText(save, "保存中…");
                Feedback(feedback, "正在提交…");
                Update();
                try
                {
                    var request = new Dictionary<string, object> { ["baseRevision"] = (int)(J.Num(target, "settingsRevision") ?? 0), ["name"] = name.Text.Trim(), ["description"] = description.Text.Trim(), ["repositories"] = repositories.Read(), ["pageAddresses"] = pages.Read() };
                    if (avatars.IsEnabled) request["avatarStyle"] = avatars.Value;
                    var result = await Api.Send("/api/projects/" + Uri.EscapeDataString(id), "PATCH", request);
                    var updated = J.Obj(result, "project");
                    if (J.Str(updated, "id") == "") throw new ApiError("服务器返回了无效的数据。", 0);
                    projects = projects.Select(p => J.Str(p, "id") == id ? updated : p).ToList();
                    pending = false;
                    CloseDialog(true);
                    RequestSync();
                }
                catch (ApiError error)
                {
                    var conflict = error.Status == 409 && (error.Code == "settings_conflict" || error.Source == RevisionConflict);
                    Feedback(feedback, conflict ? I18n.T("设置已被其他操作更新，草稿已保留。可载入最新设置后重新修改。") : CleanError(error), "error", raw: true);
                    reload.Visibility = conflict ? Visibility.Visible : Visibility.Collapsed;
                }
                finally { pending = false; Ui.SetButtonText(save, "保存设置"); Update(); Render(); }
            };
            reload.Click += async (s, e) =>
            {
                if (pending) return;
                if (Dirty() && !await Confirm(I18n.T("放弃当前草稿并载入最新设置？"))) return;
                try
                {
                    var latest = await LatestProject(id);
                    if (latest == null) { Feedback(feedback, "项目已不存在或已删除。", "error"); return; }
                    CloseDialog(true);
                    OpenSettings(id);
                }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
            };
            var cancel = Ui.Button("SecondaryButton", "取消");
            cancel.Click += async (s, e) => { if (!pending && (!Dirty() || await Confirm(I18n.T("放弃未保存的设置修改？")))) CloseDialog(true); };
            Update();
            ShowDialog(DialogCard("项目设置", J.Str(project, "name"), body, new[] { reload, cancel, save }, 600, delete), () =>
            {
                if (pending) return false;
                if (!Dirty()) return true;
                _ = Confirm(I18n.T("放弃未保存的设置修改？")).ContinueWith(t => { if (t.Result) CloseDialog(true); }, TaskScheduler.FromCurrentSynchronizationContext());
                return false;
            }, name);
        }

        // ---------- delete (archive) ----------
        void OpenDeleteProject(string id)
        {
            var project = ProjectById(id);
            if (project == null || Api.Token == "" || !Access(project)["delete"]) return;
            var target = project;
            var feedback = Ui.Feedback();
            var row = new DockPanel();
            var icon = new Controls.Icon { Kind = "folder", Margin = new Thickness(0, 2, 12, 0), VerticalAlignment = VerticalAlignment.Top };
            icon.SetResourceReference(Controls.Icon.ForegroundProperty, "B.Danger");
            row.Children.Add(icon);
            row.Children.Add(new StackPanel { Children = { Ui.Text(J.Str(project, "name"), 14, "B.Text", FontWeights.SemiBold), Ui.Text(J.Str(project, "root"), 11, "B.Muted", margin: new Thickness(0, 3, 0, 0), mono: true) } });
            var box = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Padding = new Thickness(14, 12, 14, 12), Child = row };
            box.SetResourceReference(Border.BackgroundProperty, "B.Surface2");
            box.SetResourceReference(Border.BorderBrushProperty, "B.Line");
            var sessions = ActiveCount(id);
            var body = new StackPanel { Children = { box, Ui.Text(I18n.T("项目将从列表移除，历史记录保留，不删除磁盘文件。有活动 Agent 时无法删除。"), 12, "B.Muted", margin: new Thickness(0, 12, 0, 0)) } };
            if (sessions > 0) body.Children.Add(Ui.Text(I18n.T("当前有 {n} 个活动会话，需全部结束后才能删除。", "n", sessions), 12, "B.Warning", margin: new Thickness(0, 7, 0, 0)));
            body.Children.Add(feedback);
            var pending = false;
            var confirm = Ui.Button("SolidDangerButton", "确认删除", "trash-2");
            var cancel = Ui.Button("SecondaryButton", "取消", click: (s, e) => CloseDialog());
            confirm.Click += async (s, e) =>
            {
                if (pending) return;
                pending = true;
                confirm.IsEnabled = false;
                Ui.SetButtonText(confirm, "删除中…");
                Feedback(feedback, "正在提交…");
                try
                {
                    await Api.Send($"/api/projects/{Uri.EscapeDataString(id)}/delete", "POST", new Dictionary<string, object> { ["baseRevision"] = (int)(J.Num(target, "settingsRevision") ?? 0) });
                    projects = projects.Where(p => J.Str(p, "id") != id).ToList();
                    snapshots.Remove(id);
                    messageDrafts.Remove(id);
                    noteDrafts.Remove(id);
                    pending = false;
                    CloseDialog(true);
                    if (selectedId == id) SelectProject(projects.Count > 0 ? J.Str(projects[0], "id") : "", false);
                    Render();
                    RequestSync();
                }
                catch (ApiError error)
                {
                    if (error.Status == 409 && (error.Code == "settings_conflict" || error.Source == RevisionConflict))
                        try { if (await LatestProject(id) is Dictionary<string, object> latest) target = latest; } catch (ApiError) { }
                    Feedback(feedback, CleanError(error), "error", raw: true);
                }
                finally { pending = false; confirm.IsEnabled = true; Ui.SetButtonText(confirm, "确认删除"); }
            };
            ShowDialog(DialogCard("删除项目", "", body, new[] { cancel, confirm }), () => !pending, cancel);
        }

        // ---------- members ----------
        void OpenMembers(string id)
        {
            var project = ProjectById(id);
            if (project == null || Api.Token == "" || !Access(project)["read"]) return;
            var canManage = Access(project)["manageMembers"];
            var list = new StackPanel();
            var empty = Ui.Text(I18n.T("正在加载成员…"), 12, "B.Muted", margin: new Thickness(0, 8, 0, 0));
            var feedback = Ui.Feedback();
            var username = Ui.Field("chufa.wang 用户名", maxLength: 200);
            var role = Ui.Select(new[] { ("viewer", I18n.T("查看")), ("editor", I18n.T("开发")), ("admin", I18n.T("管理")) });
            role.Margin = new Thickness(8, 0, 8, 0);
            role.MinWidth = 90;
            var add = Ui.Button("PrimaryButton", "添加", "user-plus", compact: true);
            Dictionary<string, object> data = null;
            var pending = false;
            var addLine = new Grid();
            addLine.ColumnDefinitions.Add(new ColumnDefinition());
            addLine.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            addLine.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Grid.SetColumn(role, 1);
            Grid.SetColumn(add, 2);
            addLine.Children.Add(username);
            addLine.Children.Add(role);
            addLine.Children.Add(add);
            var addRow = new StackPanel { Margin = new Thickness(0, 16, 0, 0), Children = { Ui.Text(I18n.T("添加成员"), 12, "B.Text2", FontWeights.SemiBold, new Thickness(0, 0, 0, 8)), addLine } };

            void Paint()
            {
                list.Children.Clear();
                var rows = data == null ? new List<Dictionary<string, object>>() : J.Objs(data, "members").OrderByDescending(m => J.Str(m, "role") == "owner").ThenBy(m => J.Str(m, "username"), StringComparer.Ordinal).ToList();
                foreach (var member in rows)
                {
                    var owner = J.Str(member, "role") == "owner";
                    var editable = canManage && !owner && !pending;
                    var row = new Grid { Margin = new Thickness(0, 0, 0, 6) };
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    row.ColumnDefinitions.Add(new ColumnDefinition());
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    var avatar = Ui.Avatar((J.Str(member, "username") + "?").Substring(0, 1).ToUpperInvariant());
                    var who = Ui.Text(J.Str(member, "username"), 13, "B.Text", FontWeights.SemiBold, new Thickness(10, 0, 10, 0));
                    who.VerticalAlignment = VerticalAlignment.Center;
                    Grid.SetColumn(who, 1);
                    row.Children.Add(avatar);
                    row.Children.Add(who);
                    if (owner || !canManage)
                    {
                        var badge = Ui.Badge(owner ? "owner" : "", I18n.T(RoleNames.TryGetValue(J.Str(member, "role"), out var label) ? label : J.Str(member, "role")));
                        Grid.SetColumn(badge, 3);
                        row.Children.Add(badge);
                    }
                    else
                    {
                        var userId = J.Str(member, "userId");
                        var select = Ui.Select(new[] { ("admin", I18n.T("管理")), ("editor", I18n.T("开发")), ("viewer", I18n.T("查看")) }, J.Str(member, "role"));
                        select.IsEnabled = editable;
                        select.MinHeight = 32;
                        select.MinWidth = 90;
                        select.Margin = new Thickness(0, 0, 8, 0);
                        select.SelectionChanged += (s, e) => { if (Ui.Value(select) != J.Str(member, "role")) _ = Request("/" + Uri.EscapeDataString(userId), "PATCH", new Dictionary<string, object> { ["role"] = Ui.Value(select) }, "角色已更新。"); };
                        var remove = Ui.Button("SecondaryButton", "移除", compact: true);
                        remove.IsEnabled = editable;
                        remove.Click += async (s, e) =>
                        {
                            if (!await Confirm(I18n.T("移除 {user}？其关联的 Agent 会话会立即停止。", "user", J.Str(member, "username")), "移除", true)) return;
                            await Request($"/{Uri.EscapeDataString(userId)}/remove", "POST", new Dictionary<string, object>(), "成员已移除。");
                            username.Focus();
                        };
                        Grid.SetColumn(select, 2);
                        Grid.SetColumn(remove, 3);
                        row.Children.Add(select);
                        row.Children.Add(remove);
                    }
                    var box = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Padding = new Thickness(10, 8, 10, 8), Child = row, Margin = new Thickness(0, 0, 0, 6) };
                    box.SetResourceReference(Border.BackgroundProperty, "B.Surface2");
                    box.SetResourceReference(Border.BorderBrushProperty, "B.Line");
                    list.Children.Add(box);
                }
                empty.Visibility = rows.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
                addRow.Visibility = canManage ? Visibility.Visible : Visibility.Collapsed;
                addRow.IsEnabled = !pending && data != null;
            }
            async Task Load()
            {
                try
                {
                    var result = await Api.Send($"/api/projects/{Uri.EscapeDataString(id)}/members");
                    data = result;
                }
                catch (ApiError error) { data = null; empty.Text = CleanError(error); Feedback(feedback, "成员暂不可用", "error"); }
                finally { Paint(); }
            }
            async Task<bool> Request(string path, string method, Dictionary<string, object> body, string success)
            {
                if (pending || data == null) return false;
                pending = true;
                Feedback(feedback, "正在提交…");
                Paint();
                try
                {
                    body["baseRevision"] = (int)(J.Num(data, "revision") ?? 0);
                    data = await Api.Send($"/api/projects/{Uri.EscapeDataString(id)}/members{path}", method, body);
                    Feedback(feedback, success, "success");
                    RequestSync();
                    return true;
                }
                catch (ApiError error)
                {
                    pending = false;
                    // Only a stale membership revision reloads; "already a member" and eligibility errors keep the form.
                    if (error.Status == 409 && (error.Code == "MEMBERSHIP_CONFLICT" || error.Code == "")) { await Load(); Feedback(feedback, "成员列表已被其他操作更新，已重新载入。", "error"); }
                    else Feedback(feedback, MemberErrors.TryGetValue(error.Code, out var text) ? I18n.T(text) : CleanError(error), "error", raw: true);
                    return false;
                }
                finally { pending = false; Paint(); }
            }
            add.Click += async (s, e) =>
            {
                var name = username.Text.Trim();
                if (name == "") { Feedback(feedback, "请输入用户名。", "error"); username.Focus(); return; }
                if (await Request("", "POST", new Dictionary<string, object> { ["username"] = name, ["role"] = Ui.Value(role) }, "成员已添加。")) username.Text = "";
                username.Focus();
            };
            var roles = new StackPanel { Margin = new Thickness(0, 16, 0, 0) };
            foreach (var (key, text) in new[] { ("管理", "管理设置、成员与项目规则，不能删除项目或变更所有者。"), ("开发", "发布公告和消息、编辑路线图，并让本人已配对电脑上的 Agent 直接接入。"), ("查看", "只能查看项目内容。") })
            {
                var line = new TextBlock { FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 6, 0, 0) };
                var strong = new System.Windows.Documents.Run(I18n.T(key) + "  ") { FontWeight = FontWeights.SemiBold };
                strong.SetResourceReference(System.Windows.Documents.TextElement.ForegroundProperty, "B.Text2");
                line.Inlines.Add(strong);
                line.Inlines.Add(new System.Windows.Documents.Run(I18n.T(text)));
                line.SetResourceReference(TextBlock.ForegroundProperty, "B.Muted");
                roles.Children.Add(line);
            }
            var rolesBox = new Border { BorderThickness = new Thickness(0, 1, 0, 0), Padding = new Thickness(0, 6, 0, 0), Margin = new Thickness(0, 16, 0, 0), Child = roles };
            rolesBox.SetResourceReference(Border.BorderBrushProperty, "B.Line");
            var body = new StackPanel { Children = { Ui.Notice("成员必须是中央账户系统中已开通 Agent 协调台的现有用户；这里不会创建账号或保存密码。移除成员会立即停止其关联的 Agent 会话。"), new Border { Height = 14 }, list, empty, addRow, feedback, rolesBox } };
            ShowDialog(DialogCard("项目成员", J.Str(project, "name"), body, Enumerable.Empty<Button>(), 600), () => !pending, username);
            Paint();
            _ = Load();
        }

        // ---------- my computers ----------
        void OpenDevices(string code = "")
        {
            if (Api.Token == "") return;
            var remote = Api.BaseUrl;
            var command = Ui.Field(value: $"$env:AGENT_COORD_REMOTE_BASES = \"{remote}\"\nnode cli.mjs login --base {remote} --device-name \"<电脑昵称>\"", area: true, minHeight: 0);
            command.IsReadOnly = true;
            command.MinHeight = 0;
            command.SetResourceReference(Control.FontFamilyProperty, "Mono");
            command.FontSize = 11;
            command.TextWrapping = TextWrapping.NoWrap;
            command.HorizontalScrollBarVisibility = ScrollBarVisibility.Auto;
            var userCode = Ui.Field("例如 3F9A-C21B-7D04", code, 20);
            var deviceName = Ui.Field("沿用命令里的名称", maxLength: 100);
            var pairFeedback = Ui.Feedback();
            var listFeedback = Ui.Feedback();
            var list = new StackPanel();
            var empty = Ui.Text(I18n.T("正在加载电脑…"), 12, "B.Muted", margin: new Thickness(0, 8, 0, 0));
            var approve = Ui.Button("PrimaryButton", "确认配对", "check", compact: true);
            approve.HorizontalAlignment = HorizontalAlignment.Right;
            approve.Margin = new Thickness(0, 8, 0, 0);
            List<Dictionary<string, object>> devices = null;
            var pending = false;
            if (code != "") Feedback(pairFeedback, "确认配对前请核对：配对码应与你本人电脑上命令显示的一致。");

            void Paint()
            {
                list.Children.Clear();
                foreach (var device in (devices ?? new List<Dictionary<string, object>>()).OrderByDescending(d => J.Time(d, "lastSeenAt") ?? DateTime.MinValue))
                {
                    var id = J.Str(device, "id");
                    var row = new Grid { Margin = new Thickness(0, 0, 0, 6) };
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    row.ColumnDefinitions.Add(new ColumnDefinition());
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    var name = Ui.Field(value: J.Str(device, "name"), maxLength: 100);
                    name.MinHeight = 32;
                    name.FontSize = 13;
                    name.IsEnabled = !pending;
                    var here = id == J.Str(J.Obj(bridge?.Status, "device"), "id");
                    var meta = Ui.Text((here ? I18n.T("这台电脑") + " · " : "") + I18n.T("配对于 {time}", "time", Format.Date(J.Time(device, "createdAt"))) + " · " + I18n.T("最近在线 {time}", "time", Format.Relative(J.Time(device, "lastSeenAt"))), 11, "B.Muted", margin: new Thickness(0, 3, 0, 0));
                    var main = new StackPanel { Margin = new Thickness(10, 0, 10, 0), Children = { name, meta } };
                    // What is left on the clients this computer reported, and whether agents may see it.
                    if (J.Obj(device, "quota") is Dictionary<string, object> quota && QuotaSummary(quota) is var summary && summary != "")
                        main.Children.Add(Ui.Text(summary + " · " + I18n.T(J.Bool(quota, "share") ? "已共享给 Agent" : "仅自己可见"), 11, "B.Text2", margin: new Thickness(0, 3, 0, 0)));
                    var saveName = Ui.Button("SecondaryButton", "保存名称", compact: true);
                    saveName.IsEnabled = false;
                    name.TextChanged += (s, e) => saveName.IsEnabled = !pending && name.Text.Trim() != "" && name.Text.Trim() != J.Str(device, "name");
                    saveName.Click += (s, e) => _ = Request("/" + Uri.EscapeDataString(id), "PATCH", new Dictionary<string, object> { ["name"] = name.Text.Trim() }, "名称已保存。", listFeedback);
                    var revoke = Ui.Button("SecondaryButton", "撤销", compact: true);
                    revoke.SetResourceReference(Control.ForegroundProperty, "B.Danger");
                    revoke.IsEnabled = !pending;
                    revoke.Margin = new Thickness(6, 0, 0, 0);
                    revoke.Click += async (s, e) =>
                    {
                        if (await Confirm(I18n.T("撤销 {name}？这台电脑上的 Agent 会话会立即停止。", "name", J.Str(device, "name")), "撤销", true))
                            await Request($"/{Uri.EscapeDataString(id)}/revoke", "POST", new Dictionary<string, object>(), "电脑已撤销。", listFeedback);
                    };
                    var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Top, Children = { saveName, revoke } };
                    Grid.SetColumn(main, 1);
                    Grid.SetColumn(actions, 2);
                    row.Children.Add(new Avatar("", "monitor"));
                    row.Children.Add(main);
                    row.Children.Add(actions);
                    var box = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Padding = new Thickness(10, 8, 10, 8), Child = row, Margin = new Thickness(0, 0, 0, 6) };
                    box.SetResourceReference(Border.BackgroundProperty, "B.Surface2");
                    box.SetResourceReference(Border.BorderBrushProperty, "B.Line");
                    list.Children.Add(box);
                }
                empty.Text = I18n.T(devices != null ? "暂无已配对的电脑" : "正在加载电脑…");
                empty.Visibility = devices?.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
                approve.IsEnabled = !pending;
            }
            async Task Load()
            {
                try { var result = await Api.Send("/api/devices"); if (Api.Token != "") devices = J.Objs(result, "devices").Where(d => J.Str(d, "revokedAt") == "").ToList(); }
                catch (ApiError error) { Feedback(listFeedback, CleanError(error), "error", raw: true); }
                finally { Paint(); }
            }
            async Task<bool> Request(string path, string method, Dictionary<string, object> body, string success, TextBlock target)
            {
                if (pending) return false;
                pending = true;
                Feedback(target, "正在提交…");
                Paint();
                try { await Api.Send("/api/devices" + path, method, body); Feedback(target, success, "success"); return true; }
                catch (ApiError error) { Feedback(target, CleanError(error), "error", raw: true); return false; }
                finally { pending = false; await Load(); }
            }
            approve.Click += async (s, e) =>
            {
                var value = userCode.Text.Trim();
                if (value == "") { Feedback(pairFeedback, "请输入配对码。", "error"); userCode.Focus(); return; }
                var body = new Dictionary<string, object> { ["userCode"] = value };
                if (deviceName.Text.Trim() != "") body["name"] = deviceName.Text.Trim();
                if (await Request("/pair/approve", "POST", body, "已确认配对，命令行会在几秒内完成。", pairFeedback))
                {
                    userCode.Text = deviceName.Text = "";
                    // The computer appears once its command line collects the credential (it polls every few seconds).
                    foreach (var delay in new[] { 4000, 9000 }) _ = Task.Delay(delay).ContinueWith(t => { if (DialogHost.Content != null) _ = Load(); }, TaskScheduler.FromCurrentSynchronizationContext());
                }
            };
            var pairRow = new Grid();
            pairRow.ColumnDefinitions.Add(new ColumnDefinition());
            pairRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(12) });
            pairRow.ColumnDefinitions.Add(new ColumnDefinition());
            var right = new StackPanel { Children = { Ui.LabelWithNote("电脑昵称", "可选"), deviceName } };
            Grid.SetColumn(right, 2);
            pairRow.Children.Add(new StackPanel { Children = { Ui.Label("配对码"), userCode } });
            pairRow.Children.Add(right);
            var body = new StackPanel
            {
                Children = {
                    AccountSection(), new Border { Height = 8 },
                    Ui.Section("这台电脑的额度"), LocalQuotaSection(), new Border { Height = 12 },
                    Ui.Section("这台电脑的 Agent 客户端"), new Border { Height = 8 }, LocalClientsSection(), new Border { Height = 12 },
                    Ui.Section("已连接的电脑与云服务"), new Border { Height = 10 }, list, empty, listFeedback,
                    Ui.Text(I18n.T("撤销后，这台电脑上的 Agent 会话立即停止，需要重新配对才能再接入。"), 12, "B.Muted", margin: new Thickness(0, 7, 0, 0)), new Border { Height = 12 },
                    Ui.Section("配对新电脑"),
                    Ui.Text(I18n.T("在要接入的电脑上运行下面的命令，再在这里输入它显示的配对码并确认。每台电脑只需配对一次。"), 12, "B.Muted", margin: new Thickness(0, 7, 0, 8)),
                    command, pairRow, approve, pairFeedback
                }
            };
            ShowDialog(DialogCard("控制面板", I18n.T("你的账号、已连接的电脑和客户端，以及各平台剩余额度。"), body, Enumerable.Empty<Button>(), 640), () => !pending, code != "" ? (FrameworkElement)approve : null);
            Paint();
            _ = Load();
        }

        // ---------- per-computer local folders ----------
        void OpenDirs(string id)
        {
            var project = ProjectById(id);
            if (project == null || Api.Token == "" || !Access(project)["read"]) return;
            var groups = new StackPanel();
            var feedback = Ui.Feedback();
            var noDevices = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 7, 0, 0), Visibility = Visibility.Collapsed };
            noDevices.Children.Add(Ui.Text(I18n.T("你还没有已配对的电脑。"), 12, "B.Muted"));
            var pairLink = new Button { Content = I18n.T("去配对电脑"), Margin = new Thickness(6, 0, 0, 0) };
            pairLink.SetResourceReference(StyleProperty, "LinkButton");
            pairLink.Click += (s, e) => { CloseDialog(true); OpenDevices(); };
            noDevices.Children.Add(pairLink);
            List<Dictionary<string, object>> devices = null;
            var drafts = new Dictionary<string, List<(string id, string path, string note)>>();
            var saveButtons = new Dictionary<string, Button>();
            var pending = false;
            Dictionary<string, object> Current() => ProjectById(id) ?? project;
            List<(string id, string path, string note)> Stored(string deviceId) => J.Objs(Current(), "localDirectories").Where(r => J.Str(r, "deviceId") == deviceId).Select(r => (J.Str(r, "id"), J.Str(r, "path"), J.Str(r, "note"))).ToList();
            List<(string id, string path, string note)> Draft(string deviceId) => drafts.TryGetValue(deviceId, out var rows) ? rows : drafts[deviceId] = Stored(deviceId);

            Border Group(string icon, string iconBrush, string title, bool mine)
            {
                var box = new Border { CornerRadius = new CornerRadius(10), BorderThickness = new Thickness(1), Padding = new Thickness(14, 12, 14, 12), Margin = new Thickness(0, 0, 0, 12) };
                box.SetResourceReference(Border.BackgroundProperty, "B.Surface");
                box.SetResourceReference(Border.BorderBrushProperty, mine ? "B.Mint.35" : "B.Line");
                var head = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 8) };
                var glyph = new Controls.Icon { Kind = icon, Size = 15, Margin = new Thickness(0, 0, 8, 0) };
                glyph.SetResourceReference(Controls.Icon.ForegroundProperty, iconBrush);
                head.Children.Add(glyph);
                head.Children.Add(Ui.Text(title, 13, "B.Text", FontWeights.SemiBold));
                box.Child = new StackPanel { Children = { head } };
                return box;
            }
            FrameworkElement ReadonlyRow(Dictionary<string, object> row, bool canDrop, UIElement extra = null)
            {
                var grid = new Grid();
                grid.ColumnDefinitions.Add(new ColumnDefinition());
                grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                var text = new StackPanel { Children = { Ui.Text(J.Str(row, "path"), 12, "B.Text", mono: true) } };
                if (J.Str(row, "note") != "") text.Children.Add(Ui.Text(J.Str(row, "note"), 12, "B.Muted"));
                if (extra != null) text.Children.Add(extra);
                grid.Children.Add(text);
                if (canDrop)
                {
                    var drop = Ui.IconButton("trash-2", "移除目录记录", async (s, e) =>
                    {
                        if (await Confirm(I18n.T("移除目录记录“{path}”？只删除记录，不会删除磁盘上的文件。", "path", J.Str(row, "path")), "移除", true)) await Drop(J.Str(row, "id"));
                    });
                    drop.VerticalAlignment = VerticalAlignment.Top;
                    Grid.SetColumn(drop, 1);
                    grid.Children.Add(drop);
                }
                var box = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Padding = new Thickness(10, 7, 10, 7), Margin = new Thickness(0, 0, 0, 6), Child = grid };
                box.SetResourceReference(Border.BackgroundProperty, "B.Surface2");
                box.SetResourceReference(Border.BorderBrushProperty, "B.Line");
                return box;
            }
            void Paint()
            {
                var current = Current();
                var rights = Access(current);
                var canEdit = rights["edit"] && !pending;
                var canDrop = rights["manage"] && !pending;
                var mine = devices ?? new List<Dictionary<string, object>>();
                var mineIds = new HashSet<string>(mine.Select(d => J.Str(d, "id")));
                var all = J.Objs(current, "localDirectories").ToList();
                groups.Children.Clear();
                if (!rights["edit"]) groups.Children.Add(Ui.Text(I18n.T("只读：需要开发权限。"), 12, "B.Muted", margin: new Thickness(0, 0, 0, 10)));
                foreach (var device in mine)
                {
                    var deviceId = J.Str(device, "id");
                    var rows = drafts.TryGetValue(deviceId, out var draft) ? draft : Stored(deviceId);
                    var group = Group("monitor", "B.Mint", I18n.T("我的电脑 · {name}", "name", J.Str(device, "name")), true);
                    var stack = (StackPanel)group.Child;
                    if (canEdit)
                    {
                        var add = Ui.Button("SecondaryButton", "添加目录", "plus", (s, e) => { Draft(deviceId).Add(("", "", "")); Paint(); }, true);
                        add.HorizontalAlignment = HorizontalAlignment.Right;
                        add.Margin = new Thickness(0, -38, 0, 8);
                        stack.Children.Add(add);
                    }
                    if (rows.Count == 0) stack.Children.Add(Ui.Text(I18n.T("此电脑尚未设置目录"), 12, "B.Muted"));
                    for (var index = 0; index < rows.Count; index++)
                    {
                        var at = index;
                        var line = new Grid { Margin = new Thickness(0, 0, 0, 6) };
                        line.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(3, GridUnitType.Star) });
                        line.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star) });
                        line.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                        var path = Ui.Field("C:/workspace/project", rows[at].path, 2000);
                        var note = Ui.Field("备注（可选）", rows[at].note, 2000);
                        path.IsReadOnly = note.IsReadOnly = !canEdit;
                        path.MinHeight = note.MinHeight = 34;
                        path.FontSize = note.FontSize = 13;
                        path.Margin = new Thickness(0, 0, 6, 0);
                        note.Margin = new Thickness(0, 0, 6, 0);
                        path.TextChanged += (s, e) => { var r = Draft(deviceId); r[at] = (r[at].id, path.Text, r[at].note); saveButtons[deviceId].IsEnabled = !pending; };
                        note.TextChanged += (s, e) => { var r = Draft(deviceId); r[at] = (r[at].id, r[at].path, note.Text); saveButtons[deviceId].IsEnabled = !pending; };
                        Grid.SetColumn(note, 1);
                        line.Children.Add(path);
                        line.Children.Add(note);
                        if (canEdit)
                        {
                            var remove = Ui.IconButton("x", "删除此条", (s, e) => { Draft(deviceId).RemoveAt(at); Paint(); });
                            Grid.SetColumn(remove, 2);
                            line.Children.Add(remove);
                        }
                        stack.Children.Add(line);
                    }
                    if (canEdit)
                    {
                        var save = Ui.Button("PrimaryButton", "保存此电脑的目录", "save", (s, e) => _ = Save(deviceId, Draft(deviceId), I18n.T("本地目录已保存。")), true);
                        save.HorizontalAlignment = HorizontalAlignment.Right;
                        save.Margin = new Thickness(0, 8, 0, 0);
                        save.IsEnabled = drafts.ContainsKey(deviceId);
                        saveButtons[deviceId] = save;
                        stack.Children.Add(save);
                    }
                    groups.Children.Add(group);
                }
                var imported = all.Where(r => J.Str(r, "deviceId") == "unassigned").ToList();
                if (imported.Count > 0)
                {
                    var group = Group("folder-input", "B.Warning", I18n.T("导入的目录（未归属电脑）"), false);
                    foreach (var row in imported)
                    {
                        UIElement claim = null;
                        if (canEdit && mine.Count > 0)
                        {
                            var target = Ui.Select(mine.Select(d => (J.Str(d, "id"), J.Str(d, "name"))));
                            target.MinHeight = 32;
                            var claimButton = Ui.Button("SecondaryButton", "认领", compact: true);
                            claimButton.Margin = new Thickness(6, 0, 0, 0);
                            claimButton.Click += (s, e) =>
                            {
                                var deviceId = Ui.Value(target);
                                var device = mine.FirstOrDefault(d => J.Str(d, "id") == deviceId);
                                // Sending the imported entry's own id moves it to this computer (server-side).
                                if (device != null) _ = Save(deviceId, (drafts.TryGetValue(deviceId, out var d2) ? d2 : Stored(deviceId)).Concat(new[] { (J.Str(row, "id"), J.Str(row, "path"), J.Str(row, "note")) }).ToList(), I18n.T("目录已认领到 {name}。", "name", J.Str(device, "name")));
                            };
                            claim = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 6, 0, 0), Children = { target, claimButton } };
                        }
                        ((StackPanel)group.Child).Children.Add(ReadonlyRow(row, canDrop, claim));
                    }
                    groups.Children.Add(group);
                }
                foreach (var other in all.Where(r => J.Str(r, "deviceId") != "unassigned" && !mineIds.Contains(J.Str(r, "deviceId"))).GroupBy(r => J.Str(r, "deviceId")))
                {
                    var name = other.Select(r => J.Str(r, "deviceName")).FirstOrDefault(n => n != "") ?? other.Key;
                    var group = Group("monitor", "B.Blue", name, false);
                    foreach (var row in other) ((StackPanel)group.Child).Children.Add(ReadonlyRow(row, canDrop));
                    groups.Children.Add(group);
                }
                if (groups.Children.Count == 0) groups.Children.Add(Ui.Text(I18n.T("暂无本地目录"), 12, "B.Muted"));
                noDevices.Visibility = devices != null && mine.Count == 0 && rights["edit"] ? Visibility.Visible : Visibility.Collapsed;
            }
            async Task Save(string deviceId, List<(string id, string path, string note)> entries, string success)
            {
                var current = Current();
                if (pending) return;
                pending = true;
                Feedback(feedback, "正在提交…");
                Paint();
                try
                {
                    var body = new Dictionary<string, object>
                    {
                        ["deviceId"] = deviceId,
                        ["entries"] = entries.Where(r => r.path.Trim() != "").Select(r => { var e = new Dictionary<string, object>(); if (r.id != "") e["id"] = r.id; e["path"] = r.path.Trim(); e["note"] = (r.note ?? "").Trim(); return (object)e; }).ToArray(),
                        ["baseRevision"] = (int)(J.Num(current, "settingsRevision") ?? 0)
                    };
                    var result = await Api.Send($"/api/projects/{Uri.EscapeDataString(id)}/local-directories", "PATCH", body);
                    if (J.Obj(result, "project") is Dictionary<string, object> updated && J.Str(updated, "id") != "") projects = projects.Select(p => J.Str(p, "id") == id ? updated : p).ToList();
                    drafts.Remove(deviceId);
                    Feedback(feedback, success, "success", raw: true);
                    RequestSync();
                }
                catch (ApiError error)
                {
                    if (error.Status == 409) { try { await LatestProject(id); } catch (ApiError) { } Feedback(feedback, "项目已被其他操作更新，草稿已保留，请核对后再保存。", "error"); }
                    else Feedback(feedback, CleanError(error), "error", raw: true);
                }
                finally { pending = false; Paint(); }
            }
            // Remove a stale record (e.g. from a revoked computer). Managers only; the record is metadata, no files are deleted.
            async Task Drop(string entryId)
            {
                var current = Current();
                if (pending || !Access(current)["manage"]) return;
                pending = true;
                Feedback(feedback, "正在提交…");
                Paint();
                try
                {
                    var rows = J.Objs(current, "localDirectories").Where(r => J.Str(r, "id") != entryId).Select(r => (object)new Dictionary<string, object> { ["id"] = J.Str(r, "id"), ["deviceId"] = J.Str(r, "deviceId"), ["deviceName"] = J.Str(r, "deviceName"), ["path"] = J.Str(r, "path"), ["note"] = J.Str(r, "note") }).ToArray();
                    var result = await Api.Send("/api/projects/" + Uri.EscapeDataString(id), "PATCH", new Dictionary<string, object> { ["baseRevision"] = (int)(J.Num(current, "settingsRevision") ?? 0), ["localDirectories"] = rows });
                    if (J.Obj(result, "project") is Dictionary<string, object> updated && J.Str(updated, "id") != "") projects = projects.Select(p => J.Str(p, "id") == id ? updated : p).ToList();
                    Feedback(feedback, "目录记录已移除。", "success");
                    RequestSync();
                }
                catch (ApiError error)
                {
                    if (error.Status == 409) { try { await LatestProject(id); } catch (ApiError) { } Feedback(feedback, "项目已被其他操作更新，草稿已保留，请核对后再保存。", "error"); }
                    else Feedback(feedback, CleanError(error), "error", raw: true);
                }
                finally { pending = false; Paint(); }
            }
            var body = new StackPanel { Children = { Ui.Notice("本地目录按电脑区分，每台电脑可为此项目设置一个或多个目录。你只能修改自己已配对电脑的目录；代码库和页面域名在“项目设置”中统一维护。"), new Border { Height = 14 }, groups, noDevices, feedback } };
            ShowDialog(DialogCard("本地目录", J.Str(project, "name"), body, Enumerable.Empty<Button>(), 600), () =>
            {
                if (pending) return false;
                if (drafts.Count == 0) return true;
                _ = Confirm(I18n.T("放弃未保存的设置修改？")).ContinueWith(t => { if (t.Result) CloseDialog(true); }, TaskScheduler.FromCurrentSynchronizationContext());
                return false;
            });
            Paint();
            async Task LoadDevices()
            {
                try { var result = await Api.Send("/api/devices"); devices = J.Objs(result, "devices").Where(d => J.Str(d, "revokedAt") == "").ToList(); }
                catch (ApiError error) { devices = new List<Dictionary<string, object>>(); Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { Paint(); }
            }
            _ = LoadDevices();
        }
    }
}
