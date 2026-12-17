using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using AgentDesk.Controls;
using AgentDesk.Core;
using AgentDesk.Views;

namespace AgentDesk.Panels
{
    // Roadmap tab (port of public/roadmap.js): responsible agent, HTML/CSS source with history, publish with
    // revision checks. The agent-authored page is shown by Controls/WebPage.cs, or in the browser
    // where Windows has no WebView2.
    public sealed class RoadmapPanel : StackPanel
    {
        sealed class Draft { public Dictionary<string, object> Data; public string Html; public object Base; public bool Dirty; }
        readonly MainWindow host;
        readonly Dictionary<string, Draft> drafts = new Dictionary<string, Draft>();
        string project = "", loading = "", agentKey = "", historyKey = "";
        Dictionary<string, object> shown;
        bool pending, editMode, canEdit = true, canManage = true, signedIn;
        readonly RadioButton previewTab = new RadioButton { GroupName = "roadmap-view", IsChecked = true }, codeTab = new RadioButton { GroupName = "roadmap-view" };
        readonly Button reload, assign, save, open;
        readonly WebPage page = new WebPage { Visibility = Visibility.Collapsed };
        readonly DispatcherTimer rest = new DispatcherTimer { Interval = TimeSpan.FromSeconds(30) };
        string pageKey = "";
        bool noPages;
        readonly TextBox editor = Ui.Field("未指定，可由工作中的 Agent 认领", maxLength: 120);
        readonly TextBlock meta = Ui.Text("", 12, "B.Muted"), feedback = Ui.Text("", 12, "B.Orange", margin: new Thickness(0, 6, 0, 6));
        readonly StackPanel preview = new StackPanel(), code = new StackPanel { Visibility = Visibility.Collapsed };
        readonly ContentControl note;
        readonly TextBlock empty = Ui.Text("", 12, "B.Muted"), previewHint = Ui.Text("", 12, "B.Muted");
        readonly TextBox html = Ui.Field(area: true, minHeight: 360);
        readonly ComboBox history = Ui.Select(Enumerable.Empty<(string, string)>());
        readonly ListBox suggestions = new ListBox { MaxHeight = 160, Visibility = Visibility.Collapsed };

        public RoadmapPanel(MainWindow host)
        {
            this.host = host;
            foreach (var tab in new[] { previewTab, codeTab }) { tab.SetResourceReference(StyleProperty, "Segment"); tab.Padding = new Thickness(14, 0, 14, 0); tab.MinWidth = 90; }
            previewTab.Checked += (s, e) => { editMode = false; Views(); };
            codeTab.Checked += (s, e) => { editMode = true; Views(); };
            var views = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Padding = new Thickness(3), HorizontalAlignment = HorizontalAlignment.Left, Child = new StackPanel { Orientation = Orientation.Horizontal, Children = { previewTab, codeTab } } };
            views.SetResourceReference(Border.BackgroundProperty, "B.Field");
            views.SetResourceReference(Border.BorderBrushProperty, "B.Line");
            reload = Ui.Button("SecondaryButton", "重新载入", "refresh-cw", async (s, e) => await Load(true));
            var toolbar = new DockPanel { Margin = new Thickness(0, 16, 0, 12) };
            DockPanel.SetDock(reload, Dock.Right);
            toolbar.Children.Add(reload);
            toolbar.Children.Add(views);
            Children.Add(toolbar);

            assign = Ui.Button("SecondaryButton", "设置负责人", click: async (s, e) => await Save(true));
            assign.Margin = new Thickness(10, 0, 0, 0);
            assign.VerticalAlignment = VerticalAlignment.Bottom;
            var assignment = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
            DockPanel.SetDock(assign, Dock.Right);
            assignment.Children.Add(assign);
            suggestions.SetResourceReference(BackgroundProperty, "B.Surface");
            suggestions.SetResourceReference(Control.ForegroundProperty, "B.Text2");
            suggestions.SelectionChanged += (s, e) => { if (suggestions.SelectedItem is string name) { editor.Text = name; suggestions.Visibility = Visibility.Collapsed; } };
            editor.GotKeyboardFocus += (s, e) => suggestions.Visibility = suggestions.Items.Count > 0 && editor.IsEnabled ? Visibility.Visible : Visibility.Collapsed;
            editor.LostKeyboardFocus += (s, e) => { if (!suggestions.IsKeyboardFocusWithin) suggestions.Visibility = Visibility.Collapsed; };
            assignment.Children.Add(new StackPanel { Children = { Ui.Text(I18n.T("负责 Agent"), 12, "B.Text2", FontWeights.SemiBold, new Thickness(0, 0, 0, 6)), editor, suggestions } });
            Children.Add(assignment);
            Children.Add(meta);
            Children.Add(feedback);

            open = Ui.Button("SecondaryButton", "在浏览器中打开", "external-link", (s, e) => OpenPreview());
            open.HorizontalAlignment = HorizontalAlignment.Left;
            open.Margin = new Thickness(0, 12, 0, 0);
            note = new ContentControl { Padding = new Thickness(20, 28, 20, 28), Content = new StackPanel { Children = { empty, previewHint } } };
            note.SetResourceReference(StyleProperty, "Card");
            page.BorderThickness = new Thickness(1);
            page.SetResourceReference(Border.BorderBrushProperty, "B.Line");
            foreach (var item in new FrameworkElement[] { note, page, open }) preview.Children.Add(item);
            page.Failed += () => { noPages = true; Paint(); };
            page.Beyond += host.ScrollPage;
            host.PageChanged += Fit;
            // Unseen for a while, it needs no browser.
            IsVisibleChanged += (s, e) => { rest.Stop(); if (IsVisible) { Paint(); Fit(); } else rest.Start(); };
            rest.Tick += (s, e) => { rest.Stop(); page.Close(); pageKey = ""; };
            Children.Add(preview);

            html.FontSize = 12;
            html.SetResourceReference(Control.FontFamilyProperty, "Mono");
            html.Margin = new Thickness(0, 8, 0, 8);
            html.TextChanged += (s, e) =>
            {
                if (!drafts.TryGetValue(project, out var draft) || html.Text == draft.Html) return;
                draft.Html = html.Text;
                draft.Dirty = true;
                feedback.Text = I18n.T("有未保存的修改");
                Paint();
            };
            history.MinWidth = 260;
            history.SelectionChanged += (s, e) =>
            {
                if (!drafts.TryGetValue(project, out var draft) || !(history.SelectedItem is ComboBoxItem item) || (string)item.Tag == "") return;
                var old = J.Objs(draft.Data, "history").FirstOrDefault(v => J.Str(v, "revision") == (string)item.Tag);
                if (old == null) return;
                draft.Html = J.Str(old, "html");
                draft.Dirty = true;
                html.Text = draft.Html;
                codeTab.IsChecked = true;
                feedback.Text = I18n.T("有未保存的修改");
                history.SelectedIndex = 0;
                Paint();
            };
            save = Ui.Button("PrimaryButton", "保存并发布", click: async (s, e) => await Save(false));
            var footer = new DockPanel();
            DockPanel.SetDock(save, Dock.Right);
            footer.Children.Add(save);
            footer.Children.Add(new Border { HorizontalAlignment = HorizontalAlignment.Left, Child = history });
            code.Children.Add(Ui.Text(I18n.T("HTML/CSS · 上限 64 KiB · 脚本和外部资源不执行"), 12, "B.Muted"));
            code.Children.Add(html);
            code.Children.Add(footer);
            Children.Add(code);
        }

        Draft Current() => drafts.TryGetValue(project, out var draft) ? draft : null;
        void Views()
        {
            preview.Visibility = editMode ? Visibility.Collapsed : Visibility.Visible;
            code.Visibility = editMode ? Visibility.Visible : Visibility.Collapsed;
        }

        public void Render(string id, Dictionary<string, object> snapshot, bool authorized, bool visible, Dictionary<string, bool> access)
        {
            signedIn = authorized;
            canEdit = access.TryGetValue("edit", out var edit) && edit;
            canManage = access.TryGetValue("manage", out var manage) && manage;
            if (project != id)
            {
                project = id;
                loading = "";
                var draft = Current();
                html.Text = draft?.Html ?? "";
                editor.Text = J.Str(draft?.Data, "editorAgentId");
                meta.Text = feedback.Text = "";
            }
            shown = snapshot;
            var names = J.Objs(snapshot, "agents").Select(a => J.Str(a, "agentId")).Where(n => n != "").Distinct().OrderBy(n => n, StringComparer.Ordinal).ToList();
            if (string.Join("|", names) != agentKey) { agentKey = string.Join("|", names); suggestions.ItemsSource = names; }
            Paint();
            var revision = J.Get(J.Obj(snapshot, "roadmap"), "revision") ?? 0;
            if (visible && signedIn && project != "" && (Current() == null || Json.Write(J.Get(Current().Data, "revision")) != Json.Write(revision))) _ = Load(false);
        }

        void Paint()
        {
            previewTab.Content = I18n.T("预览");
            codeTab.Content = I18n.T("编辑 HTML");
            var draft = Current();
            save.IsEnabled = !pending && signedIn && draft?.Dirty == true && canEdit;
            assign.IsEnabled = !pending && signedIn && draft != null && !draft.Dirty && canManage;
            reload.IsEnabled = !pending && signedIn;
            html.IsEnabled = !pending && signedIn && draft != null && canEdit;
            editor.IsEnabled = !pending && signedIn && draft != null && canManage;
            Views();
            if (draft == null || !signedIn) { page.Visibility = Visibility.Collapsed; pageKey = ""; return; }
            var data = draft.Data;
            meta.Text = $"{I18n.T("版本")} {J.Str(data, "revision")} · {(J.Str(data, "editorAgentId") is var who && who != "" ? Identities.Find(shown, who, "").Name : I18n.T("未指定，可由工作中的 Agent 认领"))}" +
                (J.Str(data, "updatedAt") != "" ? $" · {Format.Date(J.Time(data, "updatedAt"))} · {J.Str(data, "updatedBy")}" : "");
            var hasHtml = J.Str(data, "html") != "";
            empty.Text = I18n.T("暂无路线图");
            empty.Visibility = hasHtml ? Visibility.Collapsed : Visibility.Visible;
            previewHint.Text = I18n.T("这台电脑缺少 WebView2，路线图请在浏览器中打开。");
            previewHint.Visibility = hasHtml && noPages ? Visibility.Visible : Visibility.Collapsed;
            open.Visibility = hasHtml ? Visibility.Visible : Visibility.Collapsed;
            note.Visibility = hasHtml && !noPages ? Visibility.Collapsed : Visibility.Visible;
            if (!hasHtml || noPages) { page.Visibility = Visibility.Collapsed; pageKey = ""; }
            else if (IsVisible) _ = ShowPage($"/api/projects/{Uri.EscapeDataString(project)}/roadmap/render?v={J.Str(data, "revision")}&theme={Theme.Resolved}");
            var key = project + ":" + J.Str(data, "revision") + I18n.Language;
            if (historyKey != key)
            {
                history.Items.Clear();
                history.Items.Add(new ComboBoxItem { Tag = "", Content = I18n.T("载入历史版本") });
                foreach (var version in J.Objs(data, "history").Reverse()) history.Items.Add(new ComboBoxItem { Tag = J.Str(version, "revision"), Content = $"{I18n.T("版本")} {J.Str(version, "revision")} · {J.Str(version, "updatedBy")}" });
                history.SelectedIndex = 0;
                historyKey = key;
            }
        }

        async Task ShowPage(string address)
        {
            if (address == pageKey) return;
            pageKey = address;
            try
            {
                var content = await host.Api.Read(address);
                if (address != pageKey) return;
                page.Visibility = Visibility.Visible;
                Fit();
                var back = (Color)FindResource("C.Bg");
                await page.Show(content, System.Drawing.Color.FromArgb(back.R, back.G, back.B));
            }
            catch (ApiError error) { if (address == pageKey) { page.Visibility = Visibility.Collapsed; pageKey = ""; feedback.Text = MainWindow.CleanError(error); } }
            catch (Exception error) when (WebPage.Unavailable(error))
            {
                page.Close();
                if (address != pageKey) return;
                noPages = true;
                Paint();
            }
        }
        // The rest of the window, as the chat. A web view covers whatever WPF draws at its place, so it makes room for dialogs.
        void Fit()
        {
            if (!IsVisible) return;
            if (page.View != null) page.View.Visibility = host.Covered ? Visibility.Hidden : Visibility.Visible;
            if (page.IsVisible) page.Height = Math.Max(480, host.RoomBelow(page) - 60);
        }

        void Accept(string id, Dictionary<string, object> data)
        {
            var old = drafts.TryGetValue(id, out var previous) ? previous : null;
            var dirty = old?.Dirty == true;
            drafts[id] = new Draft { Data = data, Dirty = dirty, Html = dirty ? old.Html : J.Str(data, "html"), Base = dirty ? old.Base : J.Get(data, "revision") };
            if (id != project) return;
            if (!dirty) html.Text = J.Str(data, "html");
            if (!editor.IsKeyboardFocusWithin) editor.Text = J.Str(data, "editorAgentId");
            feedback.Text = dirty && Json.Write(old.Base) != Json.Write(J.Get(data, "revision")) ? I18n.T("路线图已有新版本，草稿未被覆盖。保存前请核对。") : dirty ? I18n.T("有未保存的修改") : "";
            Paint();
        }

        async Task Load(bool force)
        {
            var id = project;
            if (id == "" || !signedIn || loading == id) return;
            if (force && Current()?.Dirty == true && !await host.Confirm(I18n.T("放弃当前未保存的修改？"))) return;
            if (force) { drafts.Remove(id); noPages = false; }
            loading = id;
            feedback.Text = I18n.T("正在载入…");
            Paint();
            try { var result = await host.Api.Send($"/api/projects/{Uri.EscapeDataString(id)}/roadmap"); Accept(id, J.Obj(result, "roadmap")); }
            catch (ApiError error) { if (id == project) feedback.Text = error.Status == 404 ? I18n.T("路线图后端待更新；其他功能仍可正常使用。") : MainWindow.CleanError(error); }
            finally { if (loading == id) loading = ""; }
        }

        async Task Save(bool assignOnly)
        {
            var id = project;
            var draft = Current();
            if (draft == null || pending) return;
            pending = true;
            Paint();
            try
            {
                var body = assignOnly
                    ? new Dictionary<string, object> { ["baseRevision"] = J.Get(draft.Data, "revision"), ["editorAgentId"] = editor.Text.Trim() == "" ? null : editor.Text.Trim() }
                    : new Dictionary<string, object> { ["baseRevision"] = draft.Base, ["html"] = draft.Html };
                var result = await host.Api.Send($"/api/projects/{Uri.EscapeDataString(id)}/roadmap", "PATCH", body);
                draft.Dirty = false;
                Accept(id, J.Obj(result, "roadmap"));
                if (id == project) feedback.Text = I18n.T("已发布");
            }
            catch (ApiError error) { if (id == project) feedback.Text = error.Status == 409 ? I18n.T("路线图已有新版本，草稿未被覆盖。保存前请核对。") : MainWindow.CleanError(error); }
            finally { pending = false; Paint(); }
        }

        void OpenPreview()
        {
            var draft = Current();
            if (draft == null) return;
            MainWindow.OpenBrowser($"{host.Api.BaseUrl}/api/projects/{Uri.EscapeDataString(project)}/roadmap/render?v={J.Str(draft.Data, "revision")}&theme={Theme.Resolved}");
        }
    }
}
