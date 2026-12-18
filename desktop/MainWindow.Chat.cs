using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using AgentDesk.Controls;
using AgentDesk.Core;

namespace AgentDesk
{
    // The message panel as a chat: avatars, @recipients, acknowledgements and emoji (same behaviour as public/app.js).
    public partial class MainWindow
    {
        readonly ObservableCollection<ChatEntry> chatItems = new ObservableCollection<ChatEntry>();
        readonly ObservableCollection<MessageItem> recentItems = new ObservableCollection<MessageItem>();
        readonly ObservableCollection<RecipientItem> recipientItems = new ObservableCollection<RecipientItem>();
        // @ (通知): the message waits in the inbox and wakes nobody. 调度 (请求): the recipients act on it and are woken.
        readonly List<string> notified = new List<string>(), asked = new List<string>();
        readonly ObservableCollection<RecipientItem> notifyItems = new ObservableCollection<RecipientItem>(), askItems = new ObservableCollection<RecipientItem>();
        string pickingGroup = "notify", chatProject = "", chatShown = "", emojiMessage = "";
        int chatLimit = 80;
        // What this server can do; controls for anything newer stay hidden or disabled.
        Dictionary<string, object> capabilities;
        DateTime capabilitiesChecked;
        bool Supports(string name) => J.Bool(capabilities, name);

        string MyAuthor() => accountUser != null ? "user:" + J.Str(accountUser, "username") : "owner";
        Who Person(string id) => Identities.Find(Snapshot(), id, MyAuthor());
        static string Join(IEnumerable<string> names) => string.Join(I18n.Language == "en" ? ", " : "、", names);

        void InitializeChat()
        {
            MessageList.ItemsSource = chatItems;
            RecentMessages.ItemsSource = recentItems;
            RecipientOptions.ItemsSource = recipientItems;
            MentionOptions.ItemsSource = mentionItems;
            NotifyChips.ItemsSource = notifyItems;
            RequestChips.ItemsSource = askItems;
            InitializeFiles();
            MessageText.TextChanged += OnMessageText;
            MessageText.SelectionChanged += OnMessageText;
            MessageText.LostKeyboardFocus += OnMessageBlur;
            Activated += (s, e) => _ = MarkRead();
            foreach (var emoji in Identities.Emoji)
            {
                var button = new Button { Tag = emoji, Width = 34, Height = 34, Content = EmojiSprites.Image(emoji, 22) };
                button.SetResourceReference(StyleProperty, "IconButton");
                AutomationProperties.SetName(button, emoji);
                button.Click += (s, e) => PickEmoji(emoji);
                EmojiGrid.Children.Add(button);
            }
            InitializeLayout();
        }
        // The chat fills the window below its own top edge, which moves when the header wraps.
        void FitChat() => Dispatcher.BeginInvoke(new Action(() =>
        {
            if (!ChatCard.IsVisible) return;
            var height = Math.Max(400, MainScroll.ActualHeight - ChatCard.TranslatePoint(new Point(), MainScroll).Y - MainScroll.VerticalOffset - 24);
            if (Math.Abs(ChatCard.Height - height) < 1) return;
            var end = ChatScroll.ScrollableHeight - ChatScroll.VerticalOffset < 2;
            ChatCard.Height = height;
            if (end) Dispatcher.BeginInvoke(new Action(ChatScroll.ScrollToEnd), DispatcherPriority.Loaded);
        }), DispatcherPriority.Loaded);
        async Task CheckCapabilities()
        {
            if (Supports("attachments") || DateTime.UtcNow - capabilitiesChecked < TimeSpan.FromMinutes(5)) return;
            capabilitiesChecked = DateTime.UtcNow;
            try { capabilities = J.Obj(await Api.Send(Api.BaseUrl + "/health"), "capabilities"); }
            catch (ApiError) { }
            AttachButton.Visibility = Supports("attachments") ? Visibility.Visible : Visibility.Collapsed;
            if (App.Options.TryGetValue("attach", out var path) && CanAttach && !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AGENTDESK_DATA"))) { App.Options.Remove("attach"); AddFiles(path.Split('|')); }
        }

        static string DayLabel(DateTime time)
        {
            var local = time.ToLocalTime();
            var days = (DateTime.Today - local.Date).Days;
            if (days == 0) return I18n.T("今天");
            if (days == 1) return I18n.T("昨天");
            var pattern = I18n.Language == "en" ? "MMMM d" : "M月d日";
            return local.ToString(local.Year == DateTime.Today.Year ? pattern : I18n.Language == "en" ? pattern + ", yyyy" : "yyyy年" + pattern, I18n.Culture);
        }
        MessageItem MessageView(Dictionary<string, object> m, bool grouped = false)
        {
            var from = J.Str(m, "fromAgentId");
            var readers = new ValueList<Who>(J.Strs(m, "deliveredTo").Where(id => id != from).Select(Person));
            var edit = Access()["edit"] && Supports("reactions");
            var id = J.Str(m, "id");
            var reactions = J.Objs(m, "reactions").GroupBy(r => J.Str(r, "emoji")).Select(group =>
            {
                var by = group.Select(r => J.Str(r, "by")).ToList();
                return new ReactionItem { MessageId = id, Emoji = group.Key, Count = by.Count, Mine = by.Contains(MyAuthor()), Enabled = edit, Tip = I18n.T("{names} 贴了 {emoji}", "names", Join(by.Select(author => Person(author).Name)), "emoji", group.Key) };
            });
            var time = J.Time(m, "createdAt");
            return new MessageItem
            {
                Id = id, From = Identities.SenderOf(Snapshot(), m, MyAuthor()), To = Person(J.Str(m, "toAgentId")), Others = string.Join(" ", J.Strs(m, "mentions").Select(other => Person(other).Mention)), ForMe = ForMe(m) && from != MyAuthor(),
                QuoteId = J.Str(J.Obj(m, "replyTo"), "id"), QuoteName = J.Obj(m, "replyTo") is Dictionary<string, object> quote ? Identities.SenderOf(Snapshot(), quote, MyAuthor()).Name : "", QuoteText = J.Str(J.Obj(m, "replyTo"), "text"), Schedule = J.Str(m, "kind") == "schedule", RequestTip = J.Arr(m, "requests").Any() ? I18n.T("请求：{names}", "names", Join(J.Strs(m, "requests").Select(id => Person(id).Name))) : I18n.T("请求所有收件人处理"), Text = J.Str(m, "text"),
                Time = time is DateTime at ? at.ToLocalTime().ToString("HH:mm", I18n.Culture) : "", TimeTip = Format.Date(time), Ago = Format.Relative(time),
                Mine = from == MyAuthor(), Grouped = grouped, Readers = readers, Delivery = I18n.T(readers.Count > 0 ? "已确认：" : "等待确认"),
                Reactions = new ValueList<ReactionItem>(reactions), CanReact = edit,
                Files = new ValueList<AttachmentItem>(J.Objs(m, "attachments").Select(file => new AttachmentItem { Id = J.Str(file, "id"), Name = J.Str(file, "name"), Size = Format.Size((long)(J.Num(file, "size") ?? 0)), IsImage = IsPicture(file) }))
            };
        }
        void RenderMessages()
        {
            var data = Snapshot();
            var messages = Newest(J.Objs(data, "messages")).ToList();
            var query = MessageSearch.Text;
            var filter = (MessageFilter.SelectedItem as ComboBoxItem)?.Tag as string ?? "all";
            if (chatProject != selectedId) { chatProject = selectedId; chatLimit = 80; chatShown = ""; chatItems.Clear(); }
            var visible = messages.Where(m => (filter == "all" || J.Str(m, "kind") == filter) && Matches(query, J.Str(m, "text"), J.Str(m, "fromAgentId"), J.Str(m, "toAgentId"), Person(J.Str(m, "fromAgentId")).Name, Person(J.Str(m, "toAgentId")).Name, string.Join("\n", J.Strs(m, "deliveredTo")))).ToList();
            MessagesCount.Text = RecentCount.Text = messages.Count.ToString(CultureInfo.InvariantCulture);
            // Oldest first like any chat. Consecutive messages from one sender to one recipient share their heading.
            var items = new List<ChatEntry>();
            if (visible.Count > chatLimit) items.Add(new ChatMore { Id = "more", Label = I18n.T("加载更早的消息") });
            var day = "";
            Dictionary<string, object> previous = null;
            foreach (var m in visible.Take(chatLimit).Reverse())
            {
                var time = J.Time(m, "createdAt") ?? DateTime.MinValue.AddYears(2000);
                var label = DayLabel(time);
                if (label != day) { items.Add(new ChatDay { Id = "day:" + time.ToLocalTime().ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), Label = label }); day = label; previous = null; }
                items.Add(MessageView(m, previous != null && J.Str(previous, "fromAgentId") == J.Str(m, "fromAgentId") && J.Str(previous, "toAgentId") == J.Str(m, "toAgentId") && J.Str(J.Obj(previous, "fromDevice"), "id") == J.Str(J.Obj(m, "fromDevice"), "id") && time - (J.Time(previous, "createdAt") ?? time) < TimeSpan.FromMinutes(5)));
                previous = m;
            }
            var last = visible.Count > 0 ? J.Str(visible[0], "id") : "";
            var follow = chatShown != last && (chatShown == "" || ChatScroll.ScrollableHeight - ChatScroll.VerticalOffset < 120 || J.Str(visible.FirstOrDefault(), "fromAgentId") == MyAuthor());
            Collections.Reconcile(chatItems, items, (current, incoming) => current.Update(incoming));
            Collections.Reconcile(recentItems, messages.Take(4).Select(m => MessageView(m)).ToList(), (current, incoming) => current.Update(incoming));
            if (follow && tab == "messages") { chatShown = last; Dispatcher.BeginInvoke(new Action(ChatScroll.ScrollToEnd), DispatcherPriority.Loaded); }
            ChatScroll.Visibility = visible.Count > 0 ? Visibility.Visible : Visibility.Hidden;
            MessageEmpty.Visibility = visible.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
            RecentEmpty.Visibility = messages.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
            MessageEmpty.Text = I18n.T(data == null ? "正在加载消息…" : query.Trim() != "" || filter != "all" ? "没有匹配的消息" : "暂无消息");
            RenderRecipient();
            RefreshPicture();
            _ = MarkRead();
        }
        void OnMoreMessages(object sender, RoutedEventArgs e)
        {
            var below = ChatScroll.ExtentHeight - ChatScroll.VerticalOffset;
            chatLimit += 80;
            RenderMessages();
            Dispatcher.BeginInvoke(new Action(() => ChatScroll.ScrollToVerticalOffset(ChatScroll.ExtentHeight - below)), DispatcherPriority.Loaded);
        }
        // At either end of the chat the wheel moves the page, which can be taller than a small window.
        void OnChatWheel(object sender, MouseWheelEventArgs e)
        {
            if ((Keyboard.Modifiers & ModifierKeys.Control) != 0) { e.Handled = true; StepFont(Math.Sign(e.Delta)); return; }
            if (e.Delta > 0 ? ChatScroll.VerticalOffset > 0 : ChatScroll.VerticalOffset < ChatScroll.ScrollableHeight) return;
            e.Handled = true;
            MainScroll.ScrollToVerticalOffset(MainScroll.VerticalOffset - e.Delta);
        }
        // The message form sits under the chat on the messages tab and in the side pane elsewhere.
        void PlaceComposer()
        {
            var chatting = tab == "messages";
            var home = chatting ? ChatCompose : SideCompose;
            if (Composer.Parent != home)
            {
                ((Border)Composer.Parent).Child = null;
                home.Child = Composer;
            }
            SidePane.Visibility = chatting ? Visibility.Collapsed : Visibility.Visible;
            PaneHandle.Visibility = SidePane.Visibility;
            ApplyLayout();
            if (chatting) chatShown = "";
        }

        // ---------- recipients ----------
        // Everyone notified: chosen with @ and named in the text, unless also asked with 调度.
        List<string> Notified() => notified.Concat(mentioned.Where(pair => MessageText.Text.Contains("@" + pair.Value)).Select(pair => pair.Key)).Where(id => !asked.Contains(id)).Distinct().ToList();
        RecipientItem Chip(string id) => new RecipientItem { Id = id, Who = Person(id), Online = I18n.T("去掉 {name}", "name", Person(id).Name) };
        void RenderRecipient()
        {
            var notify = Notified();
            Collections.Reconcile(notifyItems, notify.Select(Chip).ToList(), (current, incoming) => current.CopyFrom(incoming));
            Collections.Reconcile(askItems, asked.Select(Chip).ToList(), (current, incoming) => current.CopyFrom(incoming));
            RecipientHint.Visibility = notify.Count == 0 && asked.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            AutomationProperties.SetName(NotifyButton, I18n.T("选择通知对象") + (notify.Count > 0 ? "：" + Join(notify.Select(id => Person(id).Name)) : ""));
            AutomationProperties.SetName(RequestButton, I18n.T("选择调度对象") + (asked.Count > 0 ? "：" + Join(asked.Select(id => Person(id).Name)) : ""));
            if (RecipientPopup.IsOpen) RenderRecipientOptions();
        }
        void RenderRecipientOptions()
        {
            var query = RecipientSearch.Text.Trim();
            var live = new HashSet<string>(J.Objs(Snapshot(), "agents").Where(Active).Select(a => J.Str(a, "agentId")));
            var ids = Candidates(query);
            if (Matches(query, "*", I18n.T("全体"), "all")) ids.Insert(0, "*");
            if (query != "" && Regex.IsMatch(query, @"^[\w.:\-]+$") && !ids.Contains(query)) ids.Add(query);
            var chosen = new HashSet<string>(pickingGroup == "request" ? asked : Notified());
            Collections.Reconcile(recipientItems, ids.Select(id => new RecipientItem { Id = id, Who = Person(id), Online = live.Contains(id) ? I18n.T("在线") : "", Selected = chosen.Contains(id) }).ToList(), (current, incoming) => current.CopyFrom(incoming));
        }
        void OnNotifyButton(object sender, RoutedEventArgs e) => OpenRecipients("notify", NotifyButton);
        void OnRequestButton(object sender, RoutedEventArgs e) => OpenRecipients("request", RequestButton);
        void OpenRecipients(string group, UIElement anchor)
        {
            pickingGroup = group;
            RecipientPopup.PlacementTarget = anchor;
            RecipientSearch.Text = "";
            RecipientPopup.IsOpen = true;
            RenderRecipientOptions();
            Dispatcher.BeginInvoke(new Action(() => RecipientSearch.Focus()), DispatcherPriority.Input);
        }
        void OnRecipientSearch(object sender, TextChangedEventArgs e) { if (RecipientPopup.IsOpen) RenderRecipientOptions(); }
        void OnRecipientKey(object sender, KeyEventArgs e)
        {
            if (e.Key == Key.Escape) { RecipientPopup.IsOpen = false; (pickingGroup == "request" ? RequestButton : NotifyButton).Focus(); e.Handled = true; }
            // Clicks tick several; Enter takes the first match and goes back to the text.
            else if (e.Key == Key.Enter && recipientItems.Count > 0) { PickRecipient(recipientItems[0].Id); RecipientPopup.IsOpen = false; MessageText.Focus(); e.Handled = true; }
        }
        void OnPickRecipient(object sender, RoutedEventArgs e) => PickRecipient((string)((FrameworkElement)sender).Tag);
        // Adds or removes one recipient of the group being chosen; the list stays open for more.
        void PickRecipient(string id)
        {
            var request = pickingGroup == "request";
            var group = request ? asked : notified;
            if ((request ? asked : Notified()).Contains(id)) { group.Remove(id); if (!request) mentioned.Remove(id); }
            else if (Notified().Concat(asked).Distinct().Count() >= 11) { Feedback(MessageFeedback, "一条消息最多发给 11 个对象。", "error"); return; }
            else { group.Add(id); if (request) { notified.Remove(id); mentioned.Remove(id); } else asked.Remove(id); }
            RecipientSearch.Text = "";
            RenderRecipient();
            SaveMessageDraft();
        }
        void OnDropNotify(object sender, RoutedEventArgs e) { var id = (string)((FrameworkElement)sender).Tag; notified.Remove(id); mentioned.Remove(id); RenderRecipient(); SaveMessageDraft(); MessageText.Focus(); }
        void OnDropRequest(object sender, RoutedEventArgs e) { asked.Remove((string)((FrameworkElement)sender).Tag); RenderRecipient(); SaveMessageDraft(); MessageText.Focus(); }

        // ---------- emoji ----------
        void OnMessageKey(object sender, KeyEventArgs e)
        {
            if (SpeechKey(e) || MentionKey(e) || PasteFiles(e)) return;
            // An input method reports Key.ImeProcessed while composing, so its Enter never sends.
            if (e.Key != Key.Enter || (Keyboard.Modifiers & ModifierKeys.Shift) != 0) return;
            e.Handled = true;
            OnSendMessage(sender, e);
        }
        void OpenEmoji(UIElement anchor, string messageId)
        {
            emojiMessage = messageId;
            EmojiPopup.PlacementTarget = anchor;
            EmojiPopup.IsOpen = true;
        }
        void OnInsertEmoji(object sender, RoutedEventArgs e) => OpenEmoji((UIElement)sender, "");
        void OnReactEmoji(object sender, RoutedEventArgs e) => OpenEmoji((UIElement)sender, (string)((FrameworkElement)sender).Tag);
        void OnReaction(object sender, RoutedEventArgs e) { if (((FrameworkElement)sender).DataContext is ReactionItem item) _ = React(item.MessageId, item.Emoji); }
        void PickEmoji(string emoji)
        {
            EmojiPopup.IsOpen = false;
            if (emojiMessage != "") { _ = React(emojiMessage, emoji); return; }
            MessageText.SelectedText = emoji;
            MessageText.CaretIndex = MessageText.SelectionStart + emoji.Length;
            MessageText.SelectionLength = 0;
            MessageText.Focus();
        }
        async Task React(string messageId, string emoji)
        {
            var projectId = selectedId;
            var current = J.Objs(Snapshot(), "messages").FirstOrDefault(m => J.Str(m, "id") == messageId);
            if (current == null) return;
            var body = new Dictionary<string, object> { ["emoji"] = emoji };
            if (J.Objs(current, "reactions").Any(r => J.Str(r, "emoji") == emoji && J.Str(r, "by") == MyAuthor())) body["remove"] = true;
            try
            {
                var result = await Api.Send("/api/messages/" + Uri.EscapeDataString(messageId) + "/reactions", "POST", body);
                if (J.Obj(result, "message") is Dictionary<string, object> message) AppendSnapshot(projectId, "messages", message);
                RenderMessages();
            }
            catch (ApiError error) { if (selectedId == projectId) Feedback(MessageFeedback, CleanError(error), "error", raw: true); }
        }
    }
}
