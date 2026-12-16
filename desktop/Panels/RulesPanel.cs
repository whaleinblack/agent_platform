using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using AgentDesk.Controls;
using AgentDesk.Core;
using AgentDesk.Views;

namespace AgentDesk.Panels
{
    // Project rules tab: read-only platform text, editable project/local text, read confirmation and agent grants.
    // Drafts are kept per project and scope; polling never overwrites a changed draft (port of the web rules view).
    public sealed class RulesPanel : StackPanel
    {
        // Base keeps the server's revision value as sent (number for project rules, hash string for local rules).
        sealed class Draft { public string Text, BaseText; public object Base; public bool Dirty, Conflict; }
        static readonly Dictionary<string, string> Scopes = new Dictionary<string, string> { ["project"] = "项目规则", ["local"] = "本地规则" };
        readonly MainWindow host;
        readonly Dictionary<string, Draft> drafts = new Dictionary<string, Draft>();
        readonly HashSet<string> inflight = new HashSet<string>();
        string project = "", error = "", pending = "", agentKey = "";
        Dictionary<string, object> data;
        DateTime loadedAt = DateTime.MinValue;

        readonly Badge statusBadge = new Badge();
        readonly TextBlock statusText = Ui.Text("", 13, "B.Text2");
        readonly Button reload, confirm;
        readonly TextBlock feedback = Ui.Feedback();
        readonly StackPanel content = new StackPanel { Visibility = Visibility.Collapsed };
        readonly TextBlock platformMeta = Ui.Text("", 11, "B.Muted", mono: true);
        readonly TextBox platformText = Pre();
        readonly Dictionary<string, (TextBox editor, Badge access, TextBlock meta, TextBlock state, Button discard, Button latest, Button save, FrameworkElement card, FrameworkElement[] editable)> cards = new Dictionary<string, (TextBox, Badge, TextBlock, TextBlock, Button, Button, Button, FrameworkElement, FrameworkElement[])>();
        readonly TextBox localManaged = Pre();
        readonly Expander localManagedBox;
        readonly ContentControl grants;
        readonly ComboBox grantAgent = Ui.Select(Enumerable.Empty<(string, string)>());
        readonly TextBox grantMinutes = Ui.Field(value: "60");
        readonly CheckBox grantProject = new CheckBox(), grantLocal = new CheckBox();
        readonly TextBox grantReason = Ui.Field("说明为什么需要此授权", maxLength: 2000, area: true, minHeight: 56);
        readonly TextBlock grantFeedback = Ui.Feedback();
        readonly Button grantSubmit;
        readonly StackPanel grantList = new StackPanel();
        readonly TextBlock grantEmpty = Ui.Text("", 12, "B.Muted", margin: new Thickness(0, 8, 0, 0));

        static TextBox Pre()
        {
            var box = Ui.Field(area: true, minHeight: 0);
            box.IsReadOnly = true;
            box.MaxHeight = 360;
            box.FontSize = 11;
            box.SetResourceReference(Control.FontFamilyProperty, "Mono");
            box.Margin = new Thickness(0, 8, 0, 0);
            return box;
        }

        public RulesPanel(MainWindow host)
        {
            this.host = host;
            reload = Ui.Button("SecondaryButton", "重新载入", "refresh-cw", (s, e) => { loadedAt = DateTime.MinValue; MainWindow.Feedback(feedback, ""); _ = Load(); }, true);
            confirm = Ui.Button("PrimaryButton", "确认当前规则", "check-check", (s, e) => { if (data != null) _ = Request("confirm", "/confirm", new Dictionary<string, object> { ["revisions"] = Confirmation().current }, "已确认当前规则。"); }, true);
            confirm.Margin = new Thickness(8, 0, 0, 0);
            var toolbar = new DockPanel { Margin = new Thickness(0, 16, 0, 16) };
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Children = { reload, confirm } };
            DockPanel.SetDock(actions, Dock.Right);
            toolbar.Children.Add(actions);
            toolbar.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Children = { statusBadge, new Border { Width = 10 }, statusText } });
            Children.Add(toolbar);
            Children.Add(Ui.Text(I18n.T("确认表示已阅读当前三级规则版本；保存修改、确认阅读与授权 Agent 是三个独立操作。"), 12, "B.Muted", margin: new Thickness(0, -4, 0, 6)));
            Children.Add(feedback);
            Children.Add(content);

            var platform = new StackPanel();
            platform.Children.Add(Head("shield", "平台规则", Ui.Badge("", I18n.T("只读"))));
            platformMeta.Margin = new Thickness(0, 6, 0, 0);
            platform.Children.Add(platformMeta);
            platform.Children.Add(Ui.Text(I18n.T("由协作平台统一提供，适用于所有项目；在项目页只能查看。"), 12, "B.Text2", margin: new Thickness(0, 6, 0, 0)));
            platform.Children.Add(Details("查看全文", platformText));
            content.Children.Add(Card("B.Blue", "C.Blue", platform));

            foreach (var scope in Scopes.Keys)
            {
                var body = new StackPanel();
                var access = Ui.Badge("", I18n.T("只读"));
                body.Children.Add(Head(scope == "project" ? "users" : "folder-cog", Scopes[scope], access));
                var meta = Ui.Text("", 11, "B.Muted", margin: new Thickness(0, 6, 0, 0), mono: true);
                body.Children.Add(meta);
                body.Children.Add(Ui.Text(I18n.T(scope == "project" ? "本项目所有 Agent 共享的约定，保存在协调台中。" : "项目根目录 AGENTS.md 中的自定义部分。保存时原样保留下方的托管协调块。"), 12, "B.Text2", margin: new Thickness(0, 6, 0, 0)));
                var editor = Ui.Field(scope == "project" ? "尚未填写项目规则" : "AGENTS.md 中暂无自定义规则", area: true, minHeight: 150);
                editor.FontSize = 12;
                editor.SetResourceReference(Control.FontFamilyProperty, "Mono");
                editor.Margin = new Thickness(0, 12, 0, 0);
                editor.TextChanged += (s, e) =>
                {
                    if (!drafts.TryGetValue(Key(scope), out var draft) || editor.IsReadOnly || editor.Text == draft.Text) return;
                    draft.Text = editor.Text;
                    draft.Dirty = draft.Text != draft.BaseText;
                    if (!draft.Dirty) draft.Conflict = false;
                    Paint();
                };
                body.Children.Add(editor);
                FrameworkElement managed = null;
                if (scope == "local") { managed = localManagedBox = Details("托管协调块（只读）", localManaged); body.Children.Add(managed); }
                var state = Ui.Text("", 12, "B.Muted", margin: new Thickness(0, 8, 0, 0));
                body.Children.Add(state);
                var discard = Ui.Button("SecondaryButton", "放弃修改", click: async (s, e) => await Discard(scope, true), compact: true);
                var latest = Ui.Button("SecondaryButton", "载入最新版本", "refresh-cw", async (s, e) =>
                {
                    if (!await host.Confirm(I18n.T("放弃对{scope}的未保存修改？", "scope", I18n.T(Scopes[scope])))) return;
                    var id = project;
                    loadedAt = DateTime.MinValue;
                    await Load();
                    if (project != id) return;
                    await Discard(scope, false);
                    editor.Focus();
                }, true);
                var save = Ui.Button("PrimaryButton", scope == "project" ? "保存项目规则" : "保存本地规则", "save", (s, e) =>
                {
                    if (drafts.TryGetValue(Key(scope), out var draft) && draft.Dirty) _ = Request(scope, "", new Dictionary<string, object> { ["scope"] = scope, ["baseRevision"] = draft.Base, ["text"] = draft.Text }, "规则已保存。");
                }, true);
                discard.Margin = latest.Margin = new Thickness(0, 0, 8, 0);
                var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0), Children = { discard, latest, save } };
                body.Children.Add(buttons);
                var card = Card(scope == "project" ? "B.Orange" : "B.Mint", scope == "project" ? "C.Orange" : "C.Mint", body);
                content.Children.Add(card);
                cards[scope] = (editor, access, meta, state, discard, latest, save, card, managed == null ? new FrameworkElement[] { editor, buttons } : new FrameworkElement[] { editor, managed, buttons });
            }

            // Grants: owner/admin lets a working agent edit rules for a limited time.
            var form = new StackPanel();
            form.Children.Add(Head("key-round", "规则修改授权", null));
            form.Children.Add(Ui.Notice("由本机管理员授予。只针对当前项目中工作中的会话，最长 24 小时，可随时撤销；同一 Agent 的新会话不继承授权。修改本地规则还需该 Agent 申领 AGENTS.md。在线账号与角色尚未实现。"));
            var columns = new Grid();
            columns.ColumnDefinitions.Add(new ColumnDefinition());
            columns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(16) });
            columns.ColumnDefinitions.Add(new ColumnDefinition());
            var right = new StackPanel { Children = { Ui.LabelWithNote("有效期", "分钟"), grantMinutes } };
            Grid.SetColumn(right, 2);
            columns.Children.Add(new StackPanel { Children = { Ui.Label("工作中的 Agent"), grantAgent } });
            columns.Children.Add(right);
            form.Children.Add(columns);
            grantProject.Content = I18n.T("项目规则");
            grantLocal.Content = I18n.T("本地规则");
            foreach (var box in new[] { grantProject, grantLocal }) { box.SetResourceReference(StyleProperty, "CheckLabel"); box.Margin = new Thickness(0, 4, 18, 0); }
            form.Children.Add(Ui.Label("授权范围"));
            form.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Children = { grantProject, grantLocal } });
            form.Children.Add(Ui.Label("授权理由"));
            form.Children.Add(grantReason);
            form.Children.Add(grantFeedback);
            grantSubmit = Ui.Button("PrimaryButton", "授予授权", "key-round", async (s, e) => await Grant(), true);
            grantSubmit.HorizontalAlignment = HorizontalAlignment.Right;
            form.Children.Add(grantSubmit);
            var subheading = Ui.Text(I18n.T("授权记录"), 12, "B.Muted", margin: new Thickness(0, 18, 0, 8));
            form.Children.Add(subheading);
            form.Children.Add(grantList);
            form.Children.Add(grantEmpty);
            grants = Card("B.Warning", "C.Warning", form);
            content.Children.Add(grants);
        }

        string Key(string scope, string id = null) => (id ?? project) + ":" + scope;
        static FrameworkElement Head(string icon, string title, Badge badge)
        {
            var row = new DockPanel();
            if (badge != null) { DockPanel.SetDock(badge, Dock.Right); row.Children.Add(badge); }
            var glyph = new Controls.Icon { Kind = icon, Size = 16, Margin = new Thickness(0, 0, 8, 0) };
            glyph.SetResourceReference(Controls.Icon.ForegroundProperty, "B.Muted");
            row.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Children = { glyph, Ui.Text(I18n.T(title), 14, "B.Text", FontWeights.SemiBold) } });
            return row;
        }
        static Expander Details(string key, UIElement body)
        {
            var expander = new Expander { Header = I18n.T(key), Content = body, Margin = new Thickness(0, 12, 0, 0), FontSize = 12 };
            expander.SetResourceReference(Control.ForegroundProperty, "B.Blue");
            return expander;
        }
        // Rules card with the short glowing accent on its left edge (.rules-card::before).
        static ContentControl Card(string brush, string color, UIElement body)
        {
            var bar = new Border { Width = 2, Height = 22, CornerRadius = new CornerRadius(2), HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(-19, 0, 0, 0), Effect = Ui.Glow(color, 8) };
            bar.SetResourceReference(Border.BackgroundProperty, brush);
            var card = new ContentControl { Content = new Grid { Children = { body, bar } }, Padding = new Thickness(18, 16, 18, 16), Margin = new Thickness(0, 0, 0, 14) };
            card.SetResourceReference(StyleProperty, "Card");
            return card;
        }

        public void Render(string id, bool visible, bool signedIn)
        {
            if (project != id)
            {
                project = id;
                data = null;
                loadedAt = DateTime.MinValue;
                error = "";
                MainWindow.Feedback(feedback, "");
            }
            if (visible && project != "" && signedIn && !inflight.Contains(project) && DateTime.UtcNow - loadedAt > TimeSpan.FromSeconds(15)) _ = Load();
            Paint();
        }

        void Accept(Dictionary<string, object> rules)
        {
            if (J.Obj(rules, "platform") == null || J.Obj(rules, "project") == null || J.Obj(rules, "local") == null || J.Obj(rules, "permissions") == null) throw new ApiError("服务器返回了无效的数据。", 0);
            data = rules;
            error = "";
            foreach (var scope in Scopes.Keys)
            {
                var revision = J.Get(J.Obj(rules, scope), "revision");
                var text = J.Str(J.Obj(rules, scope), "text");
                if (drafts.TryGetValue(Key(scope), out var draft) && draft.Dirty) draft.Conflict = Json.Write(draft.Base) != Json.Write(revision);
                else drafts[Key(scope)] = new Draft { Text = text, Base = revision, BaseText = text };
            }
        }

        async Task Load()
        {
            var id = project;
            if (id == "" || inflight.Contains(id)) return;
            inflight.Add(id);
            Paint();
            try
            {
                var result = await host.Api.Send($"/api/projects/{Uri.EscapeDataString(id)}/rules");
                if (project == id) Accept(J.Obj(result, "rules"));
            }
            catch (ApiError failure) { if (project == id) error = MainWindow.CleanError(failure); }
            finally
            {
                inflight.Remove(id);
                if (project == id) loadedAt = DateTime.UtcNow;
                Paint();
            }
        }

        (Dictionary<string, object> current, string type, string badge, string text) Confirmation()
        {
            var current = new Dictionary<string, object>();
            foreach (var scope in new[] { "platform", "project", "local" }) current[scope] = J.Get(J.Obj(data, scope), "revision");
            var confirmation = J.Obj(data, "confirmation");
            if (confirmation == null) return (current, "pending", "未确认", I18n.T("尚未确认当前规则。"));
            var changed = current.Keys.Where(scope => J.Str(J.Obj(confirmation, "revisions"), scope) != J.Str(J.Obj(data, scope), "revision")).ToList();
            if (changed.Count == 0) return (current, "confirmed", "已确认", I18n.T("已于 {time} 确认当前规则。", "time", Format.Date(J.Time(confirmation, "confirmedAt"))));
            var names = string.Join(I18n.Language == "en" ? ", " : "、", changed.Select(scope => I18n.T(scope == "platform" ? "平台规则" : Scopes[scope])));
            return (current, "pending", "已变更", I18n.T("确认后规则已变更（{scopes}），请重新阅读并确认。", "scopes", names));
        }

        static string Short(string revision) => revision.Length > 10 ? revision.Substring(0, 10) : revision;

        void Paint()
        {
            var busy = pending != "";
            content.Visibility = data != null ? Visibility.Visible : Visibility.Collapsed;
            reload.IsEnabled = project != "" && !busy && !inflight.Contains(project);
            var dirty = Scopes.Keys.Any(scope => drafts.TryGetValue(Key(scope), out var d) && d.Dirty);
            if (data == null)
            {
                statusBadge.Tone = "";
                statusBadge.Text = I18n.T(error != "" ? "规则暂不可用" : "未确认");
                statusText.Text = error != "" ? error : I18n.T("正在载入规则…");
                confirm.IsEnabled = false;
                return;
            }
            var status = Confirmation();
            statusBadge.Tone = status.type;
            statusBadge.Text = I18n.T(status.badge);
            statusText.Text = status.text;
            confirm.IsEnabled = !busy && !dirty && status.type != "confirmed";
            confirm.ToolTip = dirty ? I18n.T("有未保存的修改，请先保存或放弃后再确认。") : null;
            Ui.SetButtonText(confirm, pending == "confirm" ? "确认中…" : "确认当前规则");

            var platform = J.Obj(data, "platform");
            platformMeta.Text = J.Str(platform, "source") + "    " + I18n.T("版本 {v}", "v", Short(J.Str(platform, "revision")));
            if (platformText.Text != J.Str(platform, "text")) platformText.Text = J.Str(platform, "text");
            var permissions = J.Obj(data, "permissions");
            foreach (var scope in Scopes.Keys)
            {
                var card = cards[scope];
                var draft = drafts[Key(scope)];
                var editable = J.Bool(permissions, scope == "project" ? "editProject" : "editLocal");
                var unavailable = scope == "local" && J.Get(J.Obj(data, "local"), "available") is bool available && !available;
                foreach (var part in card.editable) part.Visibility = unavailable ? Visibility.Collapsed : Visibility.Visible;
                if (unavailable)
                {
                    card.access.Tone = "";
                    card.access.Text = I18n.T("需连接本地设备");
                    card.state.Text = I18n.T("本地规则保存在项目所在设备的 AGENTS.md 中，在线版暂不能直接查看或编辑。");
                    card.state.SetResourceReference(TextBlock.ForegroundProperty, "B.Text2");
                    continue;
                }
                if (card.editor.Text != draft.Text) card.editor.Text = draft.Text;
                card.editor.IsReadOnly = !editable || busy;
                card.access.Tone = editable ? "editable" : "";
                card.access.Text = I18n.T(editable ? "可编辑" : "只读");
                card.state.Text = I18n.T(draft.Conflict ? "服务器上已有新版本，草稿已保留。可载入最新版本后重新修改。" : draft.Dirty ? "有未保存的修改。" : editable ? "" : "只读：需要管理员或获授权的工作中 Agent。");
                card.state.SetResourceReference(TextBlock.ForegroundProperty, draft.Conflict ? "B.Danger" : draft.Dirty ? "B.Warning" : "B.Muted");
                card.discard.Visibility = draft.Dirty && !draft.Conflict ? Visibility.Visible : Visibility.Collapsed;
                card.latest.Visibility = draft.Conflict ? Visibility.Visible : Visibility.Collapsed;
                card.discard.IsEnabled = card.latest.IsEnabled = !busy;
                card.save.IsEnabled = !busy && editable && draft.Dirty;
                Ui.SetButtonText(card.save, pending == scope ? "保存中…" : scope == "project" ? "保存项目规则" : "保存本地规则");
            }
            var projectRules = J.Obj(data, "project");
            cards["project"].meta.Text = I18n.T("版本 {v}", "v", J.Str(projectRules, "revision")) + "    " + (J.Str(projectRules, "updatedAt") != "" ? I18n.T("更新于 {time} · {who}", "time", Format.Date(J.Time(projectRules, "updatedAt")), "who", J.Str(projectRules, "updatedBy")) : I18n.T("尚未保存过"));
            var local = J.Obj(data, "local");
            cards["local"].meta.Text = J.Str(local, "source") + "    " + I18n.T("版本 {v}", "v", Short(J.Str(local, "revision")));
            localManaged.Text = J.Str(local, "managedText");
            if (localManagedBox != null && cards["local"].editor.Visibility == Visibility.Visible) localManagedBox.Visibility = J.Str(local, "managedText") == "" ? Visibility.Collapsed : Visibility.Visible;
            grantLocal.IsEnabled = !(J.Get(local, "available") is bool localAvailable && !localAvailable);
            PaintGrants(busy);
        }

        void PaintGrants(bool busy)
        {
            var manage = J.Bool(J.Obj(data, "permissions"), "manageGrants");
            grants.Visibility = manage ? Visibility.Visible : Visibility.Collapsed;
            if (!manage) return;
            var snapshot = host.CurrentSnapshot;
            var working = J.Objs(snapshot, "agents").Where(a => J.Str(a, "status") == "working").Select(a => J.Str(a, "agentId")).Distinct().OrderBy(a => a, StringComparer.Ordinal).ToList();
            var key = string.Join("|", working) + I18n.Language;
            if (agentKey != key)
            {
                var previous = Ui.Value(grantAgent);
                grantAgent.Items.Clear();
                if (working.Count == 0) grantAgent.Items.Add(new ComboBoxItem { Tag = "", Content = I18n.T("当前没有工作中的 Agent") });
                foreach (var agent in working) grantAgent.Items.Add(new ComboBoxItem { Tag = agent, Content = Identities.Find(snapshot, agent, "").Name });
                grantAgent.SelectedItem = grantAgent.Items.Cast<ComboBoxItem>().FirstOrDefault(item => (string)item.Tag == previous) ?? grantAgent.Items[0];
                agentKey = key;
            }
            grantSubmit.IsEnabled = !busy && working.Count > 0;
            Ui.SetButtonText(grantSubmit, pending == "grant" ? "授权中…" : "授予授权");
            var sessions = J.Objs(snapshot, "agents").ToDictionary(a => J.Str(a, "id"), a => J.Str(a, "status"));
            var now = DateTime.UtcNow;
            grantList.Children.Clear();
            var list = J.Objs(data, "grants").OrderByDescending(g => J.Time(g, "expiresAt") ?? DateTime.MinValue).ToList();
            foreach (var grant in list)
            {
                // The server only honours grants for a session that is still working.
                var status = J.Str(grant, "revokedAt") != "" ? "已撤销" : (J.Time(grant, "expiresAt") ?? DateTime.MinValue) <= now ? "已过期" : snapshot != null && (!sessions.TryGetValue(J.Str(grant, "sessionId"), out var s) || s != "working") ? "会话已结束" : "有效";
                var head = new WrapPanel();
                head.Children.Add(Ui.Text(Identities.Find(snapshot, J.Str(grant, "agentId"), "").Name, 13, "B.Text", FontWeights.SemiBold, new Thickness(0, 0, 8, 0)));
                foreach (var scope in J.Strs(grant, "scopes")) { var b = Ui.Badge("", I18n.T(Scopes.TryGetValue(scope, out var n) ? n : scope)); b.Margin = new Thickness(0, 0, 6, 0); head.Children.Add(b); }
                head.Children.Add(Ui.Badge(status == "有效" ? "active" : "", I18n.T(status)));
                var row = new DockPanel();
                if (status == "有效")
                {
                    var grantId = J.Str(grant, "id");
                    var revoke = Ui.Button("SecondaryButton", "撤销", compact: true, click: async (sender, e) =>
                    {
                        if (await host.Confirm(I18n.T("撤销 {agent} 的规则修改授权？", "agent", Identities.Find(snapshot, J.Str(grant, "agentId"), "").Name), "撤销", true))
                            await Request("revoke", "/grants", new Dictionary<string, object> { ["grantId"] = grantId, ["revoke"] = true }, "授权已撤销。");
                    });
                    revoke.IsEnabled = !busy;
                    DockPanel.SetDock(revoke, Dock.Right);
                    row.Children.Add(revoke);
                }
                row.Children.Add(head);
                var item = new StackPanel { Children = { row, Ui.Text(J.Str(grant, "reason"), 12, "B.Text2", margin: new Thickness(0, 6, 0, 0)), Ui.Text(I18n.T("{time} 到期", "time", Format.Date(J.Time(grant, "expiresAt"))), 11, "B.Muted", margin: new Thickness(0, 6, 0, 0)) } };
                var box = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Padding = new Thickness(12, 10, 12, 10), Margin = new Thickness(0, 0, 0, 8), Child = item, Opacity = status == "有效" ? 1 : .72 };
                box.SetResourceReference(Border.BackgroundProperty, "B.Surface2");
                box.SetResourceReference(Border.BorderBrushProperty, "B.Line");
                grantList.Children.Add(box);
            }
            grantEmpty.Text = I18n.T("暂无授权记录");
            grantEmpty.Visibility = list.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
        }

        async Task Discard(string scope, bool ask)
        {
            if (!drafts.TryGetValue(Key(scope), out var draft) || data == null) return;
            if (ask && draft.Dirty && !await host.Confirm(I18n.T("放弃对{scope}的未保存修改？", "scope", I18n.T(Scopes[scope])))) return;
            var source = J.Obj(data, scope);
            drafts[Key(scope)] = new Draft { Text = J.Str(source, "text"), Base = J.Get(source, "revision"), BaseText = J.Str(source, "text") };
            Paint();
        }

        async Task Grant()
        {
            if (pending != "") return;
            var scopes = new List<string>();
            if (grantProject.IsChecked == true) scopes.Add("project");
            if (grantLocal.IsChecked == true && grantLocal.IsEnabled) scopes.Add("local");
            if (Ui.Value(grantAgent) == "" || grantReason.Text.Trim() == "" || !int.TryParse(grantMinutes.Text, out var minutes) || minutes < 1 || minutes > 1440) { MainWindow.Feedback(grantFeedback, "请填写此字段。", "error"); return; }
            if (scopes.Count == 0) { MainWindow.Feedback(grantFeedback, "请至少选择一个授权范围。", "error"); return; }
            var body = new Dictionary<string, object> { ["agentId"] = Ui.Value(grantAgent), ["scopes"] = scopes.ToArray(), ["reason"] = grantReason.Text.Trim(), ["expiresInMinutes"] = minutes };
            if (await Request("grant", "/grants", body, "授权已授予。"))
            {
                grantReason.Text = "";
                grantProject.IsChecked = grantLocal.IsChecked = false;
            }
        }

        async Task<bool> Request(string kind, string path, Dictionary<string, object> body, string success)
        {
            var id = project;
            if (id == "" || pending != "") return false;
            var target = kind == "grant" || kind == "revoke" ? grantFeedback : feedback;
            pending = kind;
            MainWindow.Feedback(target, "正在提交…");
            Paint();
            try
            {
                var result = await host.Api.Send($"/api/projects/{Uri.EscapeDataString(id)}/rules{path}", path == "" ? "PATCH" : "POST", body);
                // The save succeeded for the original project even if the user switched away since.
                if (Scopes.ContainsKey(kind)) drafts.Remove(Key(kind, id));
                if (project != id) return true;
                Accept(J.Obj(result, "rules"));
                MainWindow.Feedback(target, success, "success");
                host.RequestSync();
                return true;
            }
            catch (ApiError failure)
            {
                if (project != id) return false;
                if (failure.Status == 409 && failure.Code == "rules_conflict")
                {
                    if (drafts.TryGetValue(Key(kind, id), out var draft)) draft.Conflict = true;
                    loadedAt = DateTime.MinValue;
                }
                MainWindow.Feedback(target, MainWindow.CleanError(failure), "error", raw: true);
                return false;
            }
            finally
            {
                pending = "";
                Paint();
                if (loadedAt == DateTime.MinValue && project == id) _ = Load();
            }
        }
    }
}
