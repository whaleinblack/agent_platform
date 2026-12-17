using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using AgentDesk.Controls;
using AgentDesk.Core;
using AgentDesk.Views;

namespace AgentDesk
{
    // Dialogs (the web's <dialog> elements), project commands and account actions.
    public partial class MainWindow
    {
        Func<bool> dialogCanClose;
        bool dialogLight;
        readonly Dictionary<string, (string title, string text, string tags)> noteDrafts = new Dictionary<string, (string, string, string)>();

        // light: a click beside the card closes it. Only for pages that save every change at once, never for a form or a question.
        public void ShowDialog(FrameworkElement card, Func<bool> canClose = null, FrameworkElement focus = null, bool light = false)
        {
            ClosePicture();
            DialogHost.Content = card;
            DialogLayer.Visibility = Visibility.Visible;
            Shell.Effect = new BlurEffect { Radius = 3 };
            dialogCanClose = canClose;
            dialogLight = light;
            Dispatcher.BeginInvoke(new Action(() => (focus ?? card).Focus()), System.Windows.Threading.DispatcherPriority.Input);
        }

        public bool CloseDialog(bool force = false)
        {
            if (DialogLayer.Visibility != Visibility.Visible) return true;
            if (!force && dialogCanClose != null && !dialogCanClose()) return false;
            DialogHost.Content = null;
            DialogLayer.Visibility = Visibility.Collapsed;
            Shell.Effect = null;
            dialogCanClose = null;
            dialogLight = false;
            return true;
        }

        protected override void OnPreviewKeyDown(KeyEventArgs e)
        {
            if (PictureKey(e)) return;
            if (e.Key == Key.Escape && DialogLayer.Visibility == Visibility.Visible) { CloseDialog(); e.Handled = true; return; }
            base.OnPreviewKeyDown(e);
        }
        void OnBackdropClick(object sender, MouseButtonEventArgs e) { if (dialogLight) { CloseDialog(); e.Handled = true; } }

        // Dialog card: heading with optional context line and close button, body, and a right-aligned action row.
        public FrameworkElement DialogCard(string titleKey, string context, UIElement body, IEnumerable<Button> actions, double width = 480, Button leading = null)
        {
            var heading = new DockPanel { Margin = new Thickness(0, 0, 0, 14) };
            var close = Ui.IconButton("x", "关闭", (s, e) => CloseDialog());
            System.Windows.Automation.AutomationProperties.SetAutomationId(close, "DialogClose");
            DockPanel.SetDock(close, Dock.Right);
            heading.Children.Add(close);
            var title = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            title.Children.Add(Ui.Text(I18n.T(titleKey), 18, "B.Text", FontWeights.SemiBold));
            if (!string.IsNullOrEmpty(context)) title.Children.Add(Ui.Text(context, 12, "B.Muted", margin: new Thickness(0, 5, 0, 0)));
            heading.Children.Add(title);
            // Padding sits inside the scrolled content so focus rings near the edge are not clipped.
            var content = new StackPanel { Margin = new Thickness(24) };
            content.Children.Add(heading);
            content.Children.Add(body);
            var actionRow = new DockPanel { LastChildFill = false };
            if (leading != null) actionRow.Children.Add(leading);
            foreach (var button in actions.Reverse())
            {
                DockPanel.SetDock(button, Dock.Right);
                button.Margin = new Thickness(9, 0, 0, 0);
                actionRow.Children.Add(button);
            }
            var actionBox = new Border { BorderThickness = new Thickness(0, 1, 0, 0), Margin = new Thickness(0, 18, 0, 0), Padding = new Thickness(0, 18, 0, 0), Child = actionRow };
            actionBox.SetResourceReference(Border.BorderBrushProperty, "B.Line");
            if (actions.Any() || leading != null) content.Children.Add(actionBox);
            var scroller = new ScrollViewer { Content = content, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            var face = new Border { CornerRadius = new CornerRadius(14), BorderThickness = new Thickness(1), Child = scroller };
            face.SetResourceReference(Border.BackgroundProperty, "B.Surface");
            face.SetResourceReference(Border.BorderBrushProperty, "B.LineStrong");
            var shadow = new Border { CornerRadius = new CornerRadius(14), Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 64, ShadowDepth = 24, Direction = 270, Opacity = Theme.Resolved == "dark" ? .7 : .2 } };
            shadow.SetResourceReference(Border.BackgroundProperty, "B.Surface");
            var glow = new Border { CornerRadius = new CornerRadius(14), Effect = Ui.Glow("C.Blue", 40, .12) };
            glow.SetResourceReference(Border.BackgroundProperty, "B.Surface");
            return new Grid { Width = width, MaxHeight = Math.Max(300, ActualHeight - 40), Children = { glow, shadow, face }, Focusable = true, FocusVisualStyle = null };
        }

        static bool Required(TextBlock feedback, params TextBox[] fields)
        {
            var missing = fields.FirstOrDefault(field => field.Text.Trim() == "");
            if (missing == null) return true;
            Feedback(feedback, "请填写此字段。", "error");
            missing.Focus();
            return false;
        }

        // ----- New project -----
        void OnNewProject(object sender, RoutedEventArgs e)
        {
            if (Api.Token == "") return;
            var name = Ui.Field("项目名称", maxLength: 100);
            var root = Ui.Field("C:/workspace/project");
            var description = Ui.Field("项目描述", maxLength: 2000, area: true, minHeight: 72);
            var lease = Ui.Field(value: "45");
            var idle = Ui.Field(value: "5");
            var feedback = Ui.Feedback();
            var body = new StackPanel();
            body.Children.Add(Ui.Label("项目名称"));
            body.Children.Add(name);
            body.Children.Add(Ui.LabelWithNote("本地目录备注", "可选"));
            body.Children.Add(root);
            body.Children.Add(Ui.LabelWithNote("描述", "可选"));
            body.Children.Add(description);
            var columns = new Grid();
            columns.ColumnDefinitions.Add(new ColumnDefinition());
            columns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(16) });
            columns.ColumnDefinitions.Add(new ColumnDefinition());
            var left = new StackPanel { Children = { Ui.LabelWithNote("心跳失联超时", "秒"), lease } };
            var right = new StackPanel { Children = { Ui.LabelWithNote("空闲退出", "分钟"), idle } };
            Grid.SetColumn(right, 2);
            columns.Children.Add(left);
            columns.Children.Add(right);
            body.Children.Add(columns);
            body.Children.Add(feedback);
            var pending = false;
            var create = Ui.Button("PrimaryButton", "创建项目", "plus");
            create.Click += async (s, a) =>
            {
                if (pending || !Required(feedback, name)) return;
                if (!int.TryParse(lease.Text, out var leaseSeconds) || leaseSeconds < 15 || leaseSeconds > 300) { Feedback(feedback, "请填写此字段。", "error"); lease.Focus(); return; }
                if (!int.TryParse(idle.Text, out var idleMinutes) || idleMinutes < 1 || idleMinutes > 60) { Feedback(feedback, "请填写此字段。", "error"); idle.Focus(); return; }
                var request = new Dictionary<string, object> { ["name"] = name.Text.Trim(), ["root"] = root.Text.Trim(), ["leaseMs"] = leaseSeconds * 1000, ["idleMs"] = idleMinutes * 60000, ["installPolicy"] = false };
                if (description.Text.Trim() != "") request["description"] = description.Text.Trim();
                pending = true;
                create.IsEnabled = false;
                Ui.SetButtonText(create, "创建中…");
                Feedback(feedback, "正在提交…");
                try
                {
                    var result = await Api.Send("/api/projects", "POST", request);
                    var project = J.Obj(result, "project");
                    if (J.Str(project, "id") == "") throw new ApiError("项目已提交，但返回数据无效。请先刷新确认，避免重复创建。", 0);
                    if (!projects.Any(p => J.Str(p, "id") == J.Str(project, "id"))) projects.Add(project);
                    projectsLoaded = true;
                    pending = false;
                    CloseDialog(true);
                    SelectProject(J.Str(project, "id"), false);
                    RequestSync();
                }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { pending = false; create.IsEnabled = true; Ui.SetButtonText(create, "创建项目"); }
            };
            var cancel = Ui.Button("SecondaryButton", "取消", click: (s, a) => CloseDialog());
            ShowDialog(DialogCard("新增项目", "", body, new[] { cancel, create }), () => !pending, name);
        }

        // ----- Announcement -----
        void OnOpenNote(object sender, RoutedEventArgs e)
        {
            if (selectedId == "" || Snapshot() == null) return;
            var projectId = selectedId;
            noteDrafts.TryGetValue(projectId, out var draft);
            var title = Ui.Field("公告标题", draft.title ?? "", 200);
            var text = Ui.Field("公告内容", draft.text ?? "", 16000, area: true, minHeight: 170);
            var tags = Ui.Field("协作, 约定", draft.tags ?? "");
            var feedback = Ui.Feedback();
            void Save() => noteDrafts[projectId] = (title.Text, text.Text, tags.Text);
            foreach (var field in new[] { title, text, tags }) field.TextChanged += (s, a) => Save();
            var body = new StackPanel { Children = { Ui.Label("标题"), title, Ui.Label("内容"), text, Ui.LabelWithNote("标签", "可选"), tags, feedback } };
            var pending = false;
            var publish = Ui.Button("PrimaryButton", "发布", "pin");
            publish.Click += async (s, a) =>
            {
                if (pending || !Required(feedback, title, text)) return;
                var tagList = Regex.Split(tags.Text, "[,，、\n]").Select(tag => tag.Trim()).Where(tag => tag != "").Distinct().ToList();
                if (tagList.Count > 12 || tagList.Any(tag => tag.Length > 40)) { Feedback(feedback, "最多 12 个标签，每个标签不超过 40 个字符。", "error"); return; }
                pending = true;
                publish.IsEnabled = false;
                Ui.SetButtonText(publish, "发布中…");
                Feedback(feedback, "正在提交…");
                try
                {
                    var result = await Api.Send($"/api/projects/{Uri.EscapeDataString(projectId)}/notes", "POST", new Dictionary<string, object> { ["title"] = title.Text.Trim(), ["text"] = text.Text.Trim(), ["tags"] = tagList.ToArray() });
                    if (J.Obj(result, "note") is Dictionary<string, object> note) AppendSnapshot(projectId, "notes", note);
                    noteDrafts.Remove(projectId);
                    pending = false;
                    CloseDialog(true);
                    if (selectedId == projectId) SelectTab("board");
                    RequestSync();
                }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { pending = false; publish.IsEnabled = true; Ui.SetButtonText(publish, "发布"); Render(); }
            };
            var cancel = Ui.Button("SecondaryButton", "取消", click: (s, a) => CloseDialog());
            ShowDialog(DialogCard("发布公告", J.Str(SelectedProject(), "name"), body, new[] { cancel, publish }), () => !pending, title);
        }

        // ----- Cancel a session -----
        void OnCancelSession(object sender, RoutedEventArgs e)
        {
            var id = (string)((FrameworkElement)sender).Tag;
            var agent = J.Objs(Snapshot(), "agents").FirstOrDefault(a => J.Str(a, "id") == id);
            if (agent == null || !Active(agent) || !Access()["manage"]) return;
            var projectId = selectedId;
            var summary = Ui.Field("终止原因或交接说明", maxLength: 8000, area: true, minHeight: 72);
            var feedback = Ui.Feedback();
            var body = new StackPanel
            {
                Children = {
                    Ui.Text($"{J.Str(agent, "agentId")} · {id}", 12, "B.Text", margin: new Thickness(0, 0, 0, 9), mono: true),
                    Ui.Text(I18n.T("确认将此会话标记为已取消？"), 13, "B.Text2"),
                    Ui.LabelWithNote("说明", "可选"), summary, feedback
                }
            };
            var pending = false;
            var confirm = Ui.Button("DangerButton", "确认终止", "square");
            confirm.Click += async (s, a) =>
            {
                if (pending) return;
                var request = new Dictionary<string, object> { ["reason"] = "cancelled" };
                if (summary.Text.Trim() != "") request["summary"] = summary.Text.Trim();
                pending = true;
                confirm.IsEnabled = false;
                Ui.SetButtonText(confirm, "终止中…");
                Feedback(feedback, "正在提交…");
                try
                {
                    var result = await Api.Send($"/api/sessions/{Uri.EscapeDataString(id)}/leave", "POST", request);
                    if (J.Obj(result, "session") is Dictionary<string, object> session) AppendSnapshot(projectId, "agents", session);
                    pending = false;
                    CloseDialog(true);
                    RequestSync();
                }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { pending = false; confirm.IsEnabled = true; Ui.SetButtonText(confirm, "确认终止"); Render(); }
            };
            var keep = Ui.Button("SecondaryButton", "保留会话", click: (s, a) => CloseDialog());
            ShowDialog(DialogCard("终止会话", "", body, new[] { keep, confirm }), () => !pending, summary);
        }

        // ----- Project context menu (right-click a project) -----
        void OnProjectMenu(object sender, ContextMenuEventArgs e)
        {
            var button = (Button)sender;
            var id = (string)button.Tag;
            var project = projects.FirstOrDefault(p => J.Str(p, "id") == id);
            if (project == null || Api.Token == "") { e.Handled = true; return; }
            var rights = Access(project);
            var menu = button.ContextMenu;
            menu.Items.Clear();
            MenuItem Item(string key, string icon, bool enabled, Action run, bool danger = false)
            {
                var item = new MenuItem { Header = I18n.T(key), Tag = icon, IsEnabled = enabled };
                if (danger) item.SetResourceReference(Control.ForegroundProperty, "B.Danger");
                item.Click += (s, a) => run();
                menu.Items.Add(item);
                return item;
            }
            Item("设置", "settings", rights["manage"], () => OpenSettings(id));
            Item("项目规则", "scroll-text", true, () => { SelectProject(id); SelectTab("rules"); });
            Item("成员", "users-round", rights["read"], () => OpenMembers(id));
            Item("删除", "trash-2", rights["delete"], () => OpenDeleteProject(id), true);
        }

        void OnOpenSettings(object sender, RoutedEventArgs e) => OpenSettings(selectedId);
        void OnOpenMembers(object sender, RoutedEventArgs e) => OpenMembers(selectedId);
        void OnOpenDirs(object sender, RoutedEventArgs e) => OpenDirs(selectedId);
        void OnOpenDevices(object sender, RoutedEventArgs e) => OpenDevices();

        // ----- Account -----
        void OnAccountSettings(object sender, RoutedEventArgs e) => OpenBrowser(Api.Origin + "/account/");
        public static void OpenBrowser(string url)
        {
            // Checks read the address instead of opening the user's browser.
            if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AGENTDESK_DATA"))) { System.IO.Directory.CreateDirectory(Settings.Folder); System.IO.File.WriteAllText(System.IO.Path.Combine(Settings.Folder, "opened-url.txt"), url); return; }
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { /* No default browser registered. */ }
        }
        async void OnSignOut(object sender, RoutedEventArgs e) => await SignOut();
        async Task SignOut()
        {
            noteDrafts.Clear();
            messageDrafts.Clear();
            accountUser = null;
            accountCode = "";
            var before = Api.SignIns;
            try { await Api.Logout(); }
            catch (ApiError error) { Trace.TraceWarning("Central sign-out failed: " + error.Source); }
            if (before == Api.SignIns) RequireSignIn();
        }
        // Signed in but not allowed here: change the temporary password in the browser, or switch accounts.
        async void OnSignIn(object sender, RoutedEventArgs e)
        {
            if (accountCode == "PASSWORD_CHANGE_REQUIRED") { OpenBrowser(Api.Origin + "/account/"); return; }
            await SignOut();
            LoginIdentifier.Focus();
        }
        void OnLoginKey(object sender, KeyEventArgs e)
        {
            if (e.Key != Key.Enter) return;
            e.Handled = true;
            OnLogin(sender, e);
        }
        static readonly Dictionary<string, string> LoginErrors = new Dictionary<string, string>
        {
            ["BAD_CREDENTIALS"] = "账号或密码不正确，请使用你的出发网统一账号。",
            ["RATE_LIMITED"] = "尝试次数过多，请稍后再试。",
            ["IDENTITY_UNAVAILABLE"] = "账户服务暂时不可用，请稍后重试。"
        };
        // A second click stops waiting, for example after the browser page was closed.
        System.Threading.CancellationTokenSource browserLogin;
        async void OnBrowserLogin(object sender, RoutedEventArgs e)
        {
            if (browserLogin != null) { browserLogin.Cancel(); return; }
            browserLogin = new System.Threading.CancellationTokenSource(TimeSpan.FromMinutes(10));
            BrowserLoginText.Text = I18n.T("等待浏览器确认… 点此取消");
            Feedback(LoginFeedback, "");
            try
            {
                var signIn = new BrowserSignIn();
                var code = await signIn.Run(Api.BaseUrl, OpenBrowser, browserLogin.Token);
                ShowFromTray();
                if (code == "") return;
                await Api.LoginWithCode(code, signIn.Verifier);
                LoginPassword.Clear();
                accountCode = "";
                signInRequired = false;
                RequestSync();
            }
            catch (OperationCanceledException) { /* Cancelled here or timed out; the form is still there. */ }
            catch (ApiError error) { Feedback(LoginFeedback, I18n.T(error.Code == "APP_SIGN_IN_EXPIRED" ? "登录请求已过期，请重新点击。" : error.Source), "error", raw: true); }
            catch (System.Net.Sockets.SocketException) { Feedback(LoginFeedback, "这台电脑不允许程序接收浏览器的返回，请用账号密码登录。", "error"); }
            finally
            {
                browserLogin.Dispose();
                browserLogin = null;
                BrowserLoginText.Text = I18n.T("用浏览器登录");
            }
        }
        async void OnLogin(object sender, RoutedEventArgs e)
        {
            if (loginPending) return;
            var identifier = LoginIdentifier.Text.Trim();
            if (identifier == "") { Feedback(LoginFeedback, "请填写此字段。", "error"); LoginIdentifier.Focus(); return; }
            if (LoginPassword.Password == "") { Feedback(LoginFeedback, "请填写此字段。", "error"); LoginPassword.Focus(); return; }
            loginPending = true;
            LoginButton.IsEnabled = false;
            LoginButtonText.Text = I18n.T("登录中…");
            Feedback(LoginFeedback, "");
            try
            {
                await Api.Login(identifier, LoginPassword.Password);
                LoginPassword.Clear();
                LoginIdentifier.Text = "";
                accountCode = "";
                signInRequired = false;
                RequestSync();
            }
            catch (ApiError error)
            {
                LoginPassword.Clear();
                Feedback(LoginFeedback, I18n.T(LoginErrors.TryGetValue(error.Code, out var text) ? text : error.Source), "error", raw: true);
                LoginPassword.Focus();
            }
            finally
            {
                loginPending = false;
                LoginButton.IsEnabled = true;
                LoginButtonText.Text = I18n.T("登录");
            }
        }
    }
}
