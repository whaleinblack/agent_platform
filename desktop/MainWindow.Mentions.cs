using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;
using AgentDesk.Core;
using Forms = System.Windows.Forms;

namespace AgentDesk
{
    // People in the chat (same behaviour as public/app.js): @ completion in the text, unread messages to this user, and
    // read marks. At the beginning of the text @ chooses the recipient, later it mentions someone else as well.
    public partial class MainWindow
    {
        readonly ObservableCollection<RecipientItem> mentionItems = new ObservableCollection<RecipientItem>();
        readonly Dictionary<string, string> mentioned = new Dictionary<string, string>();
        readonly HashSet<string> reading = new HashSet<string>(), mentionsSeen = new HashSet<string>();
        // Besides the first recipient: those added with the plus, and those mentioned in the text as long as they are in it.
        readonly ObservableCollection<RecipientItem> extraItems = new ObservableCollection<RecipientItem>();
        readonly List<string> extras = new List<string>();
        readonly Dictionary<string, (string[] extras, Dictionary<string, string> mentioned)> extraDrafts = new Dictionary<string, (string[], Dictionary<string, string>)>();
        bool addingRecipient, freshRecipient = true;
        List<Dictionary<string, object>> mentionsForMe = new List<Dictionary<string, object>>();
        bool mentionsKnown;
        string notifiedProject = "";
        int mentionIndex, mentionStart = -1;

        // This computer's pairing, when it belongs to the signed-in user; messages carry it so that people with several
        // computers can be told apart.
        string MyDevice() => accountUser != null && J.Str(bridge?.Status, "account") == J.Str(accountUser, "username") ? J.Str(J.Obj(bridge?.Status, "device"), "id") : "";
        static IEnumerable<string> Targets(object message) => new[] { J.Str(message, "toAgentId") }.Concat(J.Strs(message, "mentions"));
        bool ForMe(object message) => Targets(message).Any(id => id == MyAuthor() || id.StartsWith(MyAuthor() + ":", StringComparison.Ordinal));

        // People first, then agents: working ones, those who wrote lately, and the rest.
        List<string> Candidates(string query)
        {
            var data = Snapshot();
            var known = Identities.Of(data);
            var live = J.Objs(data, "agents").Where(Active).Select(a => J.Str(a, "agentId"));
            var recent = Newest(J.Objs(data, "messages")).SelectMany(m => new[] { J.Str(m, "fromAgentId"), J.Str(m, "toAgentId") }).Where(known.ContainsKey);
            return Identities.People(data, MyAuthor()).Concat(live).Concat(recent).Concat(known.Keys.Reverse()).Distinct().Where(id => Matches(query, id, Person(id).Name)).Take(40).ToList();
        }

        void OnMessageText(object sender, RoutedEventArgs e) { if (mentioned.Count > 0) RenderExtras(); UpdateMentions(); }
        void OnMessageBlur(object sender, KeyboardFocusChangedEventArgs e) => CloseMentions();
        void CloseMentions() { mentionStart = -1; if (MentionPopup != null) MentionPopup.IsOpen = false; }
        void UpdateMentions()
        {
            if (MentionPopup == null) return;
            var found = MessageText.IsKeyboardFocused && MessageText.SelectionLength == 0 ? Regex.Match(MessageText.Text.Substring(0, MessageText.CaretIndex), @"(^|[^\w.])@([^\s@]{0,40})$") : Match.Empty;
            if (!found.Success) { CloseMentions(); return; }
            var query = found.Groups[2].Value;
            var start = MessageText.CaretIndex - query.Length - 1;
            var ids = (Matches(query, "*", I18n.T("全体"), "all") ? new[] { "*" } : new string[0]).Concat(Candidates(query)).Take(8).ToList();
            if (ids.Count == 0) { CloseMentions(); return; }
            if (start != mentionStart || !ids.SequenceEqual(mentionItems.Select(item => item.Id))) mentionIndex = 0;
            mentionStart = start;
            var live = new HashSet<string>(J.Objs(Snapshot(), "agents").Where(Active).Select(a => J.Str(a, "agentId")));
            Collections.Reconcile(mentionItems, ids.Select((id, index) => new RecipientItem { Id = id, Who = Person(id), Online = live.Contains(id) ? I18n.T("在线") : "", Selected = index == mentionIndex }).ToList(), (current, incoming) => current.CopyFrom(incoming));
            MentionPopup.Width = Math.Min(340, Math.Max(240, MessageText.ActualWidth));
            MentionPopup.IsOpen = true;
        }
        void OnPickMention(object sender, RoutedEventArgs e) => PickMention((string)((FrameworkElement)sender).Tag);
        void PickMention(string id)
        {
            var text = MessageText.Text;
            var start = mentionStart;
            if (start < 0 || start > text.Length) return;
            var end = MessageText.CaretIndex;
            var first = text.Substring(0, start).Trim() == "";
            var insert = "";
            if (!first)
            {
                var name = Person(id).Name;
                insert = "@" + name + " ";
                if (id != "*") mentioned[id] = name;
            }
            CloseMentions();
            MessageText.Text = text.Substring(0, start) + insert + text.Substring(end);
            MessageText.CaretIndex = start + insert.Length;
            // A second @ before any text adds someone; the first one chooses the recipient.
            if (id == "*") { extras.Clear(); SetRecipient(id); }
            else if (first) { if (recipientId == "*" || freshRecipient) SetRecipient(id); else if (!extras.Contains(id)) extras.Add(id); freshRecipient = false; }
            RenderExtras();
            SaveMessageDraft();
            MessageText.Focus();
            CloseMentions();
        }
        bool MentionKey(KeyEventArgs e)
        {
            if (!MentionPopup.IsOpen) return false;
            if (e.Key == Key.Down || e.Key == Key.Up)
            {
                mentionIndex = (mentionIndex + (e.Key == Key.Down ? 1 : -1) + mentionItems.Count) % mentionItems.Count;
                for (var i = 0; i < mentionItems.Count; i++) mentionItems[i].Selected = i == mentionIndex;
                (MentionOptions.ItemContainerGenerator.ContainerFromIndex(mentionIndex) as FrameworkElement)?.BringIntoView();
            }
            else if (e.Key == Key.Enter || e.Key == Key.Tab) PickMention(mentionItems[mentionIndex].Id);
            else if (e.Key == Key.Escape) CloseMentions();
            else return false;
            e.Handled = true;
            return true;
        }
        string[] Mentions(string text, string recipient) => extras.Concat(mentioned.Where(pair => text.Contains("@" + pair.Value)).Select(pair => pair.Key)).Where(id => id != recipient).Distinct().Take(10).ToArray();
        void RenderExtras()
        {
            var ids = Mentions(MessageText.Text, recipientId);
            Collections.Reconcile(extraItems, ids.Select(id => new RecipientItem { Id = id, Who = Person(id), Online = I18n.T("去掉 {name}", "name", Person(id).Name) }).ToList(), (current, incoming) => current.CopyFrom(incoming));
            RecipientAdd.Visibility = recipientId == "*" || ids.Length >= 10 ? Visibility.Collapsed : Visibility.Visible;
        }
        void SaveExtras() { if (selectedId != "") extraDrafts[selectedId] = (extras.ToArray(), new Dictionary<string, string>(mentioned)); }
        void LoadExtras(bool empty)
        {
            extras.Clear();
            mentioned.Clear();
            if (extraDrafts.TryGetValue(selectedId, out var draft)) { extras.AddRange(draft.extras); foreach (var pair in draft.mentioned) mentioned[pair.Key] = pair.Value; }
            freshRecipient = empty && extras.Count == 0;
            RenderExtras();
        }
        void ClearExtras(string projectId)
        {
            extraDrafts.Remove(projectId);
            if (selectedId != projectId) return;
            extras.Clear();
            mentioned.Clear();
            freshRecipient = true;
            RenderExtras();
        }
        void OnAddRecipient(object sender, RoutedEventArgs e) { OpenRecipients(true); }
        void OnDropRecipient(object sender, RoutedEventArgs e)
        {
            var id = (string)((FrameworkElement)sender).Tag;
            extras.Remove(id);
            mentioned.Remove(id);
            RenderExtras();
            MessageText.Focus();
        }

        // ---------- quotes ----------
        Dictionary<string, object> quoted;
        readonly Dictionary<string, string> quoteDrafts = new Dictionary<string, string>();
        Dictionary<string, object> MessageById(string id) => J.Objs(Snapshot(), "messages").FirstOrDefault(m => J.Str(m, "id") == id);
        void SetQuote(Dictionary<string, object> message)
        {
            quoted = message;
            if (selectedId != "") quoteDrafts[selectedId] = J.Str(message, "id");
            QuoteBar.Visibility = message != null ? Visibility.Visible : Visibility.Collapsed;
            if (message == null) return;
            QuoteBarName.Text = Identities.SenderOf(Snapshot(), message, MyAuthor()).Name;
            QuoteBarText.Text = J.Str(message, "text").Replace("\r", "").Replace("\n", " ");
        }
        void OnReply(object sender, RoutedEventArgs e)
        {
            var message = MessageById((string)((FrameworkElement)sender).Tag);
            if (message == null) return;
            SetQuote(message);
            var from = J.Str(message, "fromAgentId");
            var device = from + ":" + J.Str(J.Obj(message, "fromDevice"), "id");
            if (from != MyAuthor()) SetRecipient(Identities.People(Snapshot(), MyAuthor()).Contains(device) ? device : from);
            SaveMessageDraft();
            MessageText.Focus();
        }
        void OnDropQuote(object sender, RoutedEventArgs e) { SetQuote(null); MessageText.Focus(); }
        void OnShowQuoted(object sender, RoutedEventArgs e)
        {
            var id = (sender as FrameworkElement)?.DataContext is MessageItem item ? item.QuoteId : "";
            var index = Newest(J.Objs(Snapshot(), "messages")).ToList().FindIndex(m => J.Str(m, "id") == id);
            if (index < 0) return;
            MessageSearch.Text = "";
            MessageFilter.SelectedIndex = 0;
            chatLimit = Math.Max(chatLimit, index + 10);
            RenderMessages();
            var target = chatItems.OfType<MessageItem>().FirstOrDefault(m => m.Id == id);
            if (target == null) return;
            Dispatcher.BeginInvoke(new Action(async () =>
            {
                (MessageList.ItemContainerGenerator.ContainerFromItem(target) as FrameworkElement)?.BringIntoView();
                target.Found = true;
                await Task.Delay(1600);
                target.Found = false;
            }), DispatcherPriority.Loaded);
        }

        // Tray notice for messages to this user, also from projects that are not open. One for another of the user's
        // computers is left to that computer.
        void TakeMentions(Dictionary<string, object> list)
        {
            mentionsForMe = J.Objs(list, "mentions").ToList();
            var device = MyDevice();
            foreach (var item in mentionsForMe)
            {
                if (!mentionsSeen.Add(J.Str(item, "id")) || !mentionsKnown || tray == null) continue;
                if (device != "" && !J.Strs(item, "to").Any(id => id == MyAuthor() || id == MyAuthor() + ":" + device)) continue;
                if (IsActive && tab == "messages" && J.Str(item, "projectId") == selectedId) continue;
                notifiedProject = J.Str(item, "projectId");
                tray.ShowBalloonTip(8000, Identities.Sender(item) + " · " + J.Str(projects.FirstOrDefault(p => J.Str(p, "id") == notifiedProject), "name"), J.Str(item, "text"), Forms.ToolTipIcon.Info);
            }
            mentionsKnown = true;
        }
        void OpenNotified()
        {
            ShowFromTray();
            if (notifiedProject == "" || !projects.Any(p => J.Str(p, "id") == notifiedProject)) return;
            SelectProject(notifiedProject);
            notifiedProject = "";
            foreach (RadioButton button in Tabs.Children) if ((string)button.Tag == "messages") button.IsChecked = true;
            Render();
        }
        int UnreadIn(string projectId) => mentionsForMe.Count(item => J.Str(item, "projectId") == projectId);

        // Messages to this user count as read once they are on screen.
        async Task MarkRead()
        {
            if (!Supports("people") || Api.Token == "" || tab != "messages" || !IsActive || !IsVisible || WindowState == WindowState.Minimized) return;
            var projectId = selectedId;
            var ids = J.Objs(Snapshot(), "messages").Where(m => ForMe(m) && J.Str(m, "fromAgentId") != MyAuthor() && !J.Strs(m, "deliveredTo").Contains(MyAuthor())).Select(m => J.Str(m, "id")).Where(reading.Add).ToArray();
            if (ids.Length == 0) return;
            try
            {
                await Api.Send("/api/messages/read", "POST", new Dictionary<string, object> { ["projectId"] = projectId, ["messageIds"] = ids });
                mentionsForMe.RemoveAll(item => ids.Contains(J.Str(item, "id")));
                RenderProjects();
            }
            catch (ApiError) { reading.ExceptWith(ids); }
        }
    }
}
