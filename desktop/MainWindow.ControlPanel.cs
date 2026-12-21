using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using AgentDesk.Controls;
using AgentDesk.Core;
using AgentDesk.Views;

namespace AgentDesk
{
    // The control panel (same as the web page's): the account, this computer's usage of its coding clients, its agent
    // clients, the computers and cloud services paired with the account, and pairing. It opens from the account's
    // picture at the top left.
    public partial class MainWindow
    {
        void OnOpenControlPanel(object sender, RoutedEventArgs e) => OpenDevices();

        // The account's picture when chufa.wang has one, otherwise its first letter.
        void RenderBrand()
        {
            ControlPanelButton.ApplyTemplate();
            if (!(ControlPanelButton.Template.FindName("BrandLetter", ControlPanelButton) is TextBlock letter) || !(ControlPanelButton.Template.FindName("BrandUser", ControlPanelButton) is TextBlock user) || !(ControlPanelButton.Template.FindName("BrandPicture", ControlPanelButton) is Ellipse picture)) return;
            var name = J.Str(accountUser, "username");
            letter.Text = name.Length > 0 ? name.Substring(0, 1).ToUpperInvariant() : "";
            user.Text = name != "" ? name : I18n.T("在线工作区");
            var url = AccountPicture();
            picture.Visibility = url != null ? Visibility.Visible : Visibility.Collapsed;
            letter.Visibility = url != null ? Visibility.Collapsed : Visibility.Visible;
            if (url != null && (picture.Tag as string) != url.AbsoluteUri)
            {
                picture.Tag = url.AbsoluteUri;
                try { picture.Fill = new ImageBrush(new BitmapImage(url)) { Stretch = Stretch.UniformToFill }; }
                catch (Exception error) when (error is ArgumentException || error is NotSupportedException || error is System.IO.IOException) { picture.Visibility = Visibility.Collapsed; letter.Visibility = Visibility.Visible; }
            }
        }
        // Only an address on the platform's own site, or HTTPS.
        Uri AccountPicture()
        {
            foreach (var key in new[] { "avatarUrl", "avatar", "picture" })
            {
                var value = J.Str(accountUser, key);
                if (value.StartsWith("/") && !value.StartsWith("//") && Uri.TryCreate(new Uri(Api.Origin), value, out var local)) return local;
                if (Uri.TryCreate(value, UriKind.Absolute, out var remote) && remote.Scheme == Uri.UriSchemeHttps) return remote;
            }
            return null;
        }

        static readonly Dictionary<string, string> ProviderNames = new Dictionary<string, string> { ["claude"] = "Claude Code", ["codex"] = "Codex", ["gemini"] = "Gemini CLI", ["antigravity"] = "Antigravity", ["qwen"] = "Qwen Code", ["kimi"] = "Kimi", ["deepseek"] = "DeepSeek", ["grok"] = "Grok", ["copilot"] = "GitHub Copilot", ["cursor"] = "Cursor" };
        static string QuotaError(string code) => I18n.T(code == "not_signed_in" ? "未登录" : code == "token_expired" ? "令牌已过期，打开该客户端后会自动续期" : code == "no_usage_yet" ? "还没有用量记录" : code == "no_key" ? "未填写 API Key：在下面填写后可查看余额" : code == "key_rejected" ? "API Key 无效或已停用" : code == "insufficient" ? "余额不足" : "暂时无法读取");
        static string Money(Dictionary<string, object> b) => (J.Str(b, "currency") == "CNY" ? "¥" : J.Str(b, "currency") + " ") + (J.Num(b, "total") ?? 0).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture);
        // 2602万 in Chinese and Japanese, 26M in English.
        static string Tokens(double tokens) => I18n.Language == "en"
            ? (tokens >= 1e6 ? (tokens / 1e6).ToString("0.#") + "M" : tokens >= 1e3 ? (tokens / 1e3).ToString("0.#") + "k" : tokens.ToString("0"))
            : (tokens >= 1e8 ? (tokens / 1e8).ToString("0.#") + (I18n.Language == "ja" ? "億" : "亿") : tokens >= 1e4 ? (tokens / 1e4).ToString("0.#") + "万" : tokens.ToString("0"));
        static string UsageLine(Dictionary<string, object> u) => I18n.T(J.Str(u, "id") == "today" ? "今天" : J.Str(u, "id") == "month" ? "本月" : J.Str(u, "id")) + "  " + I18n.T("{n} 次请求", "n", (int)(J.Num(u, "requests") ?? 0)) + " · " + I18n.T("{n} tokens", "n", Tokens(J.Num(u, "tokens") ?? 0));

        // One client's usage: a bar per window with what is left and when it resets.
        static FrameworkElement QuotaView(Dictionary<string, object> provider)
        {
            var panel = new StackPanel { Margin = new Thickness(0, 0, 0, 8) };
            var head = new WrapPanel();
            head.Children.Add(Ui.Text(ProviderNames.TryGetValue(J.Str(provider, "id"), out var name) ? name : J.Str(provider, "id"), 13, "B.Text", FontWeights.SemiBold));
            if (J.Str(provider, "plan") != "") head.Children.Add(QuotaChip(J.Str(provider, "plan")));
            if (J.Str(provider, "account") != "") head.Children.Add(Ui.Text(J.Str(provider, "account"), 11, "B.Muted", margin: new Thickness(8, 1, 0, 0)));
            panel.Children.Add(head);
            if (J.Str(provider, "error") != "") panel.Children.Add(Ui.Text(QuotaError(J.Str(provider, "error")), 12, "B.Muted", margin: new Thickness(0, 4, 0, 0)));
            // A prepaid balance (DeepSeek) and plain usage counts (Qwen Code) for clients that publish no percentage.
            foreach (var balance in J.Objs(provider, "balances"))
                panel.Children.Add(Ui.Text(I18n.T("余额") + "  " + Money(balance) + ((J.Num(balance, "granted") ?? 0) > 0 ? "  (" + I18n.T("含赠送 {n}", "n", (J.Num(balance, "granted") ?? 0).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture)) + ")" : ""), 13, "B.Text", FontWeights.SemiBold, new Thickness(0, 5, 0, 0)));
            foreach (var usage in J.Objs(provider, "totals")) panel.Children.Add(Ui.Text(UsageLine(usage), 12, "B.Text2", margin: new Thickness(0, 4, 0, 0)));
            foreach (var window in J.Objs(provider, "windows"))
            {
                var used = J.Num(window, "usedPercent") ?? 0;
                var left = Math.Max(0, (int)Math.Round(100 - used));
                var row = new Grid { Margin = new Thickness(0, 5, 0, 0) };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(64) });
                row.ColumnDefinitions.Add(new ColumnDefinition());
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                var label = Ui.Text(J.Str(window, "id"), 11, "B.Text2");
                label.FontFamily = new FontFamily("Consolas");
                var track = new Border { Height = 8, CornerRadius = new CornerRadius(4), VerticalAlignment = VerticalAlignment.Center, ToolTip = I18n.T("已用 {n}%", "n", used) };
                track.SetResourceReference(Border.BackgroundProperty, "B.Surface3");
                var fill = new Grid();
                fill.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(left, 0.01), GridUnitType.Star) });
                fill.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(100 - left, 0.01), GridUnitType.Star) });
                var bar = new Border { CornerRadius = new CornerRadius(4) };
                bar.SetResourceReference(Border.BackgroundProperty, left <= 10 ? "B.Danger" : left <= 30 ? "B.Orange" : "B.Mint");
                fill.Children.Add(bar);
                track.Child = fill;
                var amount = Ui.Text(I18n.T("剩 {n}%", "n", left), 12, "B.Text", FontWeights.SemiBold, new Thickness(8, 0, 0, 0));
                Grid.SetColumn(track, 1);
                Grid.SetColumn(amount, 2);
                row.Children.Add(label);
                row.Children.Add(track);
                row.Children.Add(amount);
                panel.Children.Add(row);
                if (J.Time(window, "resetsAt") is DateTime reset) panel.Children.Add(Ui.Text(I18n.T("{time} 重置", "time", Format.Date(reset)), 11, "B.Muted", margin: new Thickness(64, 2, 0, 0)));
            }
            return panel;
        }
        static Border QuotaChip(string text)
        {
            var chip = new Border { CornerRadius = new CornerRadius(8), Padding = new Thickness(6, 0, 6, 0), Margin = new Thickness(6, 1, 0, 0), VerticalAlignment = VerticalAlignment.Center, Child = Ui.Text(text, 10.5, "B.Text2") };
            chip.SetResourceReference(Border.BackgroundProperty, "B.Surface3");
            return chip;
        }
        // A line for a computer in the list: what is left on each client it reported.
        static string QuotaSummary(Dictionary<string, object> quota) => string.Join("  ·  ", J.Objs(quota, "providers").Where(p => J.Objs(p, "windows").Any() || J.Objs(p, "balances").Any() || J.Objs(p, "totals").Any()).Select(p =>
            (ProviderNames.TryGetValue(J.Str(p, "id"), out var name) ? name : J.Str(p, "id")) + " " + string.Join(" ", J.Objs(p, "windows").Select(w => J.Str(w, "id") + " " + I18n.T("剩 {n}%", "n", Math.Max(0, (int)Math.Round(100 - (J.Num(w, "usedPercent") ?? 0)))))
                .Concat(J.Objs(p, "balances").Select(Money)).Concat(J.Objs(p, "totals").Where(u => J.Str(u, "id") == "today").Select(UsageLine)))));

        FrameworkElement AccountSection()
        {
            var name = J.Str(accountUser, "username");
            var row = new DockPanel { Margin = new Thickness(0, 4, 0, 4) };
            var signOut = Ui.Button("SecondaryButton", "退出登录", "log-out", async (s, e) => { CloseDialog(true); await SignOut(); }, compact: true);
            signOut.SetResourceReference(Control.ForegroundProperty, "B.Danger");
            System.Windows.Automation.AutomationProperties.SetAutomationId(signOut, "PanelSignOut");
            var settings = Ui.Button("SecondaryButton", "账户设置", "user-cog", (s, e) => OpenBrowser(Api.Origin + "/account/"), compact: true);
            var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Children = { settings, signOut } };
            signOut.Margin = new Thickness(6, 0, 0, 0);
            DockPanel.SetDock(actions, Dock.Right);
            row.Children.Add(actions);
            var avatar = new Avatar(name.Length > 0 ? name.Substring(0, 1).ToUpperInvariant() : "?") { Width = 44, Height = 44 };
            if (avatar.Children[avatar.Children.Count - 1] is TextBlock letter) letter.FontSize = 18;
            row.Children.Add(avatar);
            var text = new StackPanel { Margin = new Thickness(12, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
            var title = Ui.Text(name, 15, "B.Text", FontWeights.SemiBold);
            System.Windows.Automation.AutomationProperties.SetAutomationId(title, "PanelAccountName");
            text.Children.Add(title);
            if (J.Str(accountUser, "role") != "") text.Children.Add(Ui.Text(I18n.T("全站角色：{role}", "role", J.Str(accountUser, "role")), 11, "B.Muted"));
            row.Children.Add(text);
            return row;
        }

        // This computer: whether its usage is read and shared, and what it read.
        FrameworkElement LocalQuotaSection()
        {
            var panel = new StackPanel();
            var running = bridge?.State == "running";
            var state = J.Obj(bridge?.Status, "quota");
            var enabled = new CheckBox { IsChecked = J.Bool(state, "enabled"), IsEnabled = running, VerticalAlignment = VerticalAlignment.Center };
            var share = new CheckBox { IsChecked = J.Bool(state, "share"), IsEnabled = running && J.Bool(state, "enabled"), VerticalAlignment = VerticalAlignment.Center };
            foreach (var (box, id) in new[] { (enabled, "QuotaEnabled"), (share, "QuotaShare") }) { box.SetResourceReference(StyleProperty, "Switch"); System.Windows.Automation.AutomationProperties.SetAutomationId(box, id); }
            var list = new StackPanel { Margin = new Thickness(0, 10, 0, 0) };
            var feedback = Ui.Feedback();
            var refresh = Ui.Button("SecondaryButton", "立即刷新", "refresh-cw", compact: true);
            refresh.IsEnabled = running && J.Bool(state, "enabled");
            // DeepSeek has no local sign-in to read: its balance needs an API key the user enters here, kept on this computer only.
            var keySet = false;
            var keyBox = new PasswordBox { Width = 260, IsEnabled = running };
            System.Windows.Automation.AutomationProperties.SetAutomationId(keyBox, "DeepSeekKey");
            keyBox.SetResourceReference(StyleProperty, "PasswordField");
            var keyState = Ui.Text("", 11, "B.Muted", margin: new Thickness(8, 0, 8, 0));
            keyState.VerticalAlignment = VerticalAlignment.Center;
            var saveKey = Ui.Button("SecondaryButton", "保存", compact: true);
            var forget = Ui.Button("SecondaryButton", "删除", compact: true);
            forget.Margin = new Thickness(6, 0, 0, 0);
            void Paint(Dictionary<string, object> current)
            {
                list.Children.Clear();
                var providers = J.Objs(current, "providers").ToList();
                if (!J.Bool(current, "enabled")) list.Children.Add(Ui.Text(I18n.T("打开后，协调台每 5 分钟读取这台电脑上 Claude Code、Codex 的剩余额度，Qwen Code 的用量，以及用你填写的 Key 查询的 DeepSeek 余额。只读取，不会改动这些客户端的登录。"), 12, "B.Muted"));
                else if (providers.Count == 0) list.Children.Add(Ui.Text(I18n.T("这台电脑上没有找到 Claude Code、Codex、DeepSeek 或 Qwen Code。"), 12, "B.Muted"));
                foreach (var provider in providers) list.Children.Add(Box(QuotaView(provider)));
                share.IsEnabled = refresh.IsEnabled = running && J.Bool(current, "enabled");
                keySet = J.Bool(J.Obj(current, "keys"), "deepseek");
                keyState.Text = I18n.T(keySet ? "已填写（不会再显示）" : "未填写");
                forget.Visibility = keySet ? Visibility.Visible : Visibility.Collapsed;
            }
            async Task Save(Dictionary<string, object> change)
            {
                enabled.IsEnabled = share.IsEnabled = refresh.IsEnabled = false;
                Feedback(feedback, "正在读取额度…");
                try { var result = await bridge.Send(change == null ? "/quota/refresh" : "/settings", change == null ? null : new Dictionary<string, object> { ["quota"] = change }); Paint(result); Feedback(feedback, ""); }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { enabled.IsEnabled = running; }
            }
            async Task SaveKey(string value)
            {
                saveKey.IsEnabled = forget.IsEnabled = false;
                Feedback(feedback, "正在保存…");
                try { var result = await bridge.Send("/quota/keys", new Dictionary<string, object> { ["deepseek"] = value }); keyBox.Clear(); Paint(result); Feedback(feedback, value == null ? "已删除。" : "已保存。", "success"); }
                catch (ApiError error) { Feedback(feedback, CleanError(error), "error", raw: true); }
                finally { saveKey.IsEnabled = forget.IsEnabled = running; }
            }
            saveKey.Click += async (s, e) => { if (keyBox.Password.Trim() != "") await SaveKey(keyBox.Password.Trim()); };
            forget.Click += async (s, e) => await SaveKey(null);
            enabled.Click += async (s, e) => await Save(new Dictionary<string, object> { ["enabled"] = enabled.IsChecked == true });
            share.Click += async (s, e) => await Save(new Dictionary<string, object> { ["share"] = share.IsChecked == true });
            refresh.Click += async (s, e) => await Save(null);
            if (!running) panel.Children.Add(Ui.Text(I18n.T("本地服务没有运行，额度监控暂不可用。"), 12, "B.Muted", margin: new Thickness(0, 6, 0, 0)));
            panel.Children.Add(SettingRow("额度监控", enabled));
            panel.Children.Add(SettingRow("共享给我项目里的 Agent（只共享百分比，不含账号）", share));
            panel.Children.Add(list);
            refresh.HorizontalAlignment = HorizontalAlignment.Left;
            refresh.Margin = new Thickness(0, 4, 0, 0);
            panel.Children.Add(refresh);
            var keyRow = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 6, 0, 0), Children = { keyBox, keyState, saveKey, forget } };
            panel.Children.Add(Ui.Text(I18n.T("DeepSeek API Key（只保存在这台电脑，用来查询余额）"), 12, "B.Text2", margin: new Thickness(0, 12, 0, 0)));
            panel.Children.Add(keyRow);
            panel.Children.Add(feedback);
            Paint(state ?? new Dictionary<string, object>());
            return panel;
        }

        // The agent clients installed here and whether they are connected; connecting and waking stay in the local service dialog.
        FrameworkElement LocalClientsSection()
        {
            var panel = new StackPanel();
            var items = J.Objs(bridge?.Status, "clients").ToList();
            if (bridge?.State != "running") panel.Children.Add(Ui.Text(I18n.T("本地服务没有运行。"), 12, "B.Muted"));
            else if (items.Count == 0) panel.Children.Add(Ui.Text(I18n.T("没有检测到已知的 Agent 客户端。"), 12, "B.Muted"));
            foreach (var item in items)
            {
                var connected = J.Bool(item, "connected");
                panel.Children.Add(Box(DotRow(connected ? "working" : "", J.Str(item, "name"), I18n.T(!connected ? "未接入" : item.ContainsKey("ready") && !J.Bool(item, "ready") ? "已接入 · 还不能自动唤起" : "已接入"))));
            }
            var manage = Ui.Button("SecondaryButton", "管理接入与唤起", "network", (s, e) => { CloseDialog(true); OpenBridge(); }, compact: true);
            manage.HorizontalAlignment = HorizontalAlignment.Left;
            manage.Margin = new Thickness(0, 4, 0, 0);
            panel.Children.Add(manage);
            return panel;
        }
    }
}
