using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Linq;
using System.Runtime.CompilerServices;

namespace AgentDesk
{
    public abstract class Observable : INotifyPropertyChanged
    {
        public event PropertyChangedEventHandler PropertyChanged;
        protected void Set<T>(ref T field, T value, [CallerMemberName] string name = null)
        {
            if (EqualityComparer<T>.Default.Equals(field, value)) return;
            field = value;
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
        }
        public string Id { get; set; }
    }

    public static class Collections
    {
        // Keyed in-place update (the web's reconcile): existing rows keep focus, expansion and scroll position.
        public static void Reconcile<T>(ObservableCollection<T> target, IList<T> items, Action<T, T> update) where T : Observable
        {
            var existing = target.ToDictionary(item => item.Id);
            for (var index = 0; index < items.Count; index++)
            {
                var incoming = items[index];
                if (existing.TryGetValue(incoming.Id, out var current))
                {
                    update(current, incoming);
                    var at = target.IndexOf(current);
                    if (at != index) target.Move(at, index);
                }
                else target.Insert(index, incoming);
            }
            while (target.Count > items.Count) target.RemoveAt(target.Count - 1);
        }
    }

    public sealed class ProjectItem : Observable
    {
        string name, subtitle, signal, tip, unread = ""; bool selected;
        public string Unread { get => unread; set => Set(ref unread, value); }
        public string Name { get => name; set => Set(ref name, value); }
        public string Subtitle { get => subtitle; set => Set(ref subtitle, value); }
        public string Signal { get => signal; set => Set(ref signal, value); }
        public string Tip { get => tip; set => Set(ref tip, value); }
        public bool Selected { get => selected; set => Set(ref selected, value); }
        public void CopyFrom(ProjectItem other) { Name = other.Name; Subtitle = other.Subtitle; Signal = other.Signal; Tip = other.Tip; Selected = other.Selected; Unread = other.Unread; }
    }

    public sealed class AgentRow : Observable
    {
        string agentId, task, origin, status, statusName, progress, files, claims, conflicts, heartbeat, heartbeatTip, lease, cancelTip, where, modelName, modelCode, effort, client, historyTip, leaveTip, owner, wakeText, wakeTip, activity, activityName, subagents; bool expired, active, selected, canLeave, wakes;
        Core.Who who;
        public Core.Who Who { get => who; set => Set(ref who, value); }
        public string AgentId { get => agentId; set => Set(ref agentId, value); }
        public string Task { get => task; set => Set(ref task, value); }
        public string Origin { get => origin; set => Set(ref origin, value); }
        public string Status { get => status; set => Set(ref status, value); }
        public string StatusName { get => statusName; set => Set(ref statusName, value); }
        public string Progress { get => progress; set => Set(ref progress, value); }
        public string Files { get => files; set => Set(ref files, value); }
        public string Claims { get => claims; set => Set(ref claims, value); }
        public string Conflicts { get => conflicts; set => Set(ref conflicts, value); }
        public string Heartbeat { get => heartbeat; set => Set(ref heartbeat, value); }
        public string HeartbeatTip { get => heartbeatTip; set => Set(ref heartbeatTip, value); }
        public string Lease { get => lease; set => Set(ref lease, value); }
        public string CancelTip { get => cancelTip; set => Set(ref cancelTip, value); }
        public bool Expired { get => expired; set => Set(ref expired, value); }
        public bool Active { get => active; set => Set(ref active, value); }
        public bool Selected { get => selected; set => Set(ref selected, value); }
        // Online, local or cloud, wakeable, left the project; the declared model, its ID and the reasoning effort.
        public string Where { get => where; set => Set(ref where, value); }
        public string ModelName { get => modelName; set => Set(ref modelName, value); }
        public string ModelCode { get => modelCode; set => Set(ref modelCode, value); }
        public string Effort { get => effort; set => Set(ref effort, value); }
        public string Client { get => client; set => Set(ref client, value); }
        public string HistoryTip { get => historyTip; set => Set(ref historyTip, value); }
        public string LeaveTip { get => leaveTip; set => Set(ref leaveTip, value); }
        public bool CanLeave { get => canLeave; set => Set(ref canLeave, value); }
        // Person · computer · client · local or cloud; the wake light; active, idle or offline; running subagents.
        public string Owner { get => owner; set => Set(ref owner, value); }
        public bool Wakes { get => wakes; set => Set(ref wakes, value); }
        public string WakeText { get => wakeText; set => Set(ref wakeText, value); }
        public string WakeTip { get => wakeTip; set => Set(ref wakeTip, value); }
        public string Activity { get => activity; set => Set(ref activity, value); }
        public string ActivityName { get => activityName; set => Set(ref activityName, value); }
        public string Subagents { get => subagents; set => Set(ref subagents, value); }
        public void CopyFrom(AgentRow o)
        {
            Owner = o.Owner; Wakes = o.Wakes; WakeText = o.WakeText; WakeTip = o.WakeTip; Activity = o.Activity; ActivityName = o.ActivityName; Subagents = o.Subagents;
            Where = o.Where; ModelName = o.ModelName; ModelCode = o.ModelCode; Effort = o.Effort; Client = o.Client; HistoryTip = o.HistoryTip; LeaveTip = o.LeaveTip; CanLeave = o.CanLeave;
            AgentId = o.AgentId; Who = o.Who; Task = o.Task; Origin = o.Origin; Status = o.Status; StatusName = o.StatusName; Progress = o.Progress; Files = o.Files; Claims = o.Claims;
            Conflicts = o.Conflicts; Heartbeat = o.Heartbeat; HeartbeatTip = o.HeartbeatTip; Lease = o.Lease; CancelTip = o.CancelTip; Expired = o.Expired; Active = o.Active; Selected = o.Selected;
        }
    }

    // Lists compare by content, so an unchanged message keeps its controls during a sync.
    public sealed class ValueList<T> : List<T>
    {
        public ValueList(IEnumerable<T> items) : base(items) { }
        public override bool Equals(object other) => other is ValueList<T> list && this.SequenceEqual(list);
        public override int GetHashCode() => Count;
    }
    public abstract class ChatEntry : Observable { public abstract void Update(ChatEntry incoming); }
    public class ChatDay : ChatEntry
    {
        string label;
        public string Label { get => label; set => Set(ref label, value); }
        public override void Update(ChatEntry o) => Label = ((ChatDay)o).Label;
    }
    public sealed class ChatMore : ChatDay { }
    public sealed class ReactionItem
    {
        public string MessageId { get; set; }
        public string Emoji { get; set; }
        public int Count { get; set; }
        public bool Mine { get; set; }
        public bool Enabled { get; set; }
        public string Tip { get; set; }
        public System.Windows.Media.ImageSource Image => Controls.EmojiSprites.Get(Emoji);
        public string Fallback => Image == null ? Emoji : "";
        public override bool Equals(object other) => other is ReactionItem o && MessageId == o.MessageId && Emoji == o.Emoji && Count == o.Count && Mine == o.Mine && Enabled == o.Enabled && Tip == o.Tip;
        public override int GetHashCode() => (MessageId + Emoji).GetHashCode();
    }
    public sealed class MessageItem : ChatEntry
    {
        Core.Who from, to; string text, time, timeTip, ago, delivery, others = "", quoteName = "", quoteText = ""; bool schedule, mine, grouped, canReact, forMe; ValueList<Core.Who> readers; ValueList<ReactionItem> reactions;
        public Core.Who From { get => from; set => Set(ref from, value); }
        public Core.Who To { get => to; set => Set(ref to, value); }
        // Further people and agents mentioned in the text.
        public string Others { get => others; set => Set(ref others, value); }
        public bool ForMe { get => forMe; set => Set(ref forMe, value); }
        // The message this one quotes: its sender and beginning.
        public string QuoteId { get; set; } = "";
        public string QuoteName { get => quoteName; set => Set(ref quoteName, value); }
        public string QuoteText { get => quoteText; set => Set(ref quoteText, value); }
        public bool Found { get => found; set => Set(ref found, value); }
        bool found;
        public string Text { get => text; set => Set(ref text, value); }
        public string Time { get => time; set => Set(ref time, value); }
        public string TimeTip { get => timeTip; set => Set(ref timeTip, value); }
        public string Ago { get => ago; set => Set(ref ago, value); }
        public string Delivery { get => delivery; set => Set(ref delivery, value); }
        public bool Schedule { get => schedule; set => Set(ref schedule, value); }
        string requestTip;
        public string RequestTip { get => requestTip; set => Set(ref requestTip, value); }
        public bool Mine { get => mine; set => Set(ref mine, value); }
        public bool Grouped { get => grouped; set => Set(ref grouped, value); }
        public bool CanReact { get => canReact; set => Set(ref canReact, value); }
        public ValueList<Core.Who> Readers { get => readers; set => Set(ref readers, value); }
        public ValueList<ReactionItem> Reactions { get => reactions; set => Set(ref reactions, value); }
        public ValueList<AttachmentItem> Files { get => files; set => Set(ref files, value); }
        ValueList<AttachmentItem> files;
        public override void Update(ChatEntry entry)
        {
            var o = (MessageItem)entry;
            From = o.From; To = o.To; Others = o.Others; ForMe = o.ForMe; QuoteId = o.QuoteId; QuoteName = o.QuoteName; QuoteText = o.QuoteText; Text = o.Text; Time = o.Time; TimeTip = o.TimeTip; Ago = o.Ago; Delivery = o.Delivery; Schedule = o.Schedule; RequestTip = o.RequestTip;
            Mine = o.Mine; Grouped = o.Grouped; CanReact = o.CanReact; Readers = o.Readers; Reactions = o.Reactions; Files = o.Files;
        }
    }
    public sealed class RecipientItem : Observable
    {
        Core.Who who; string online; bool selected;
        public Core.Who Who { get => who; set => Set(ref who, value); }
        public string Online { get => online; set => Set(ref online, value); }
        public bool Selected { get => selected; set => Set(ref selected, value); }
        public void CopyFrom(RecipientItem o) { Who = o.Who; Online = o.Online; Selected = o.Selected; }
    }

    public sealed class NoteItem : Observable
    {
        string title, author, time, text; ValueList<string> tags;
        public string Title { get => title; set => Set(ref title, value); }
        public string Author { get => author; set => Set(ref author, value); }
        public string Time { get => time; set => Set(ref time, value); }
        public string Text { get => text; set => Set(ref text, value); }
        public ValueList<string> Tags { get => tags; set => Set(ref tags, value); }
        public bool HasTags => Tags?.Count > 0;
        public void CopyFrom(NoteItem o) { Title = o.Title; Author = o.Author; Time = o.Time; Text = o.Text; Tags = o.Tags; }
    }

    public sealed class NoteWeek : Observable
    {
        string label, count; bool open;
        public string Key { get; set; }
        public string Label { get => label; set => Set(ref label, value); }
        public string Count { get => count; set => Set(ref count, value); }
        public bool Open { get => open; set => Set(ref open, value); }
        public ObservableCollection<NoteItem> Notes { get; } = new ObservableCollection<NoteItem>();
    }

    public sealed class EventItem : Observable
    {
        string title, time, details, icon;
        public string Title { get => title; set => Set(ref title, value); }
        public string Time { get => time; set => Set(ref time, value); }
        public string Details { get => details; set => Set(ref details, value); }
        public string Icon { get => icon; set => Set(ref icon, value); }
        public void CopyFrom(EventItem o) { Title = o.Title; Time = o.Time; Details = o.Details; Icon = o.Icon; }
    }
}
