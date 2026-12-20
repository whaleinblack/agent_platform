using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Automation;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using AgentDesk.Controls;
using AgentDesk.Core;
using AgentDesk.Views;

namespace AgentDesk
{
    // Avatars in the conversation: a left click shows who it is (same card as public/app.js), a right click notifies (@)
    // that agent or person with the next message.
    public partial class MainWindow
    {
        Popup whoCard;

        void OnAvatarClick(object sender, MouseButtonEventArgs e)
        {
            if (!(sender is AgentAvatar avatar) || avatar.Who == null || avatar.Who.All || avatar.Who.Id == "") return;
            e.Handled = true;
            ShowWhoCard(avatar.Who.Id, avatar);
        }
        void OnAvatarRightClick(object sender, MouseButtonEventArgs e)
        {
            if (!(sender is AgentAvatar avatar) || avatar.Who == null || avatar.Who.All || avatar.Who.Id == "") return;
            e.Handled = true;
            NotifyFromAvatar(avatar.Who.Id);
        }
        void NotifyFromAvatar(string id, string group = "notify")
        {
            if (id == MyAuthor() || !Access()["edit"]) return;
            if (!(group == "request" ? asked : Notified()).Contains(id)) { var previous = pickingGroup; pickingGroup = group; PickRecipient(id); pickingGroup = previous; }
            Feedback(MessageFeedback, I18n.T(group == "request" ? "已加入调度：{name}" : "已 @ {name}", "name", Person(id).Name), "success", raw: true);
            MessageText.Focus();
        }

        void ShowWhoCard(string id, FrameworkElement anchor)
        {
            var data = Snapshot();
            var who = Person(id);
            var body = new StackPanel { Width = 300 };
            var head = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
            head.Children.Add(new AgentAvatar { Who = who, Size = 52, Margin = new Thickness(0, 0, 12, 0) });
            var names = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            names.Children.Add(Ui.Text(who.Name, 14, "B.Text", FontWeights.SemiBold));
            names.Children.Add(Ui.Text(who.Person ? I18n.T("成员") : id, 10.5, "B.Muted", mono: !who.Person));
            head.Children.Add(names);
            body.Children.Add(head);
            var entry = who.Person ? null : Roster(data).FirstOrDefault(r => r.AgentId == id);
            if (entry != null)
            {
                var session = entry.Latest;
                var where = WhereText(data, entry);
                body.Children.Add(Ui.Text((where != "" ? where + " · " : "") + StatusName(J.Str(session, "status")), 11, entry.Live ? "B.Mint" : "B.Muted", FontWeights.SemiBold, new Thickness(0, 0, 0, 6)));
                var model = J.Str(session, "model");
                body.Children.Add(Ui.Text(model != "" ? Identities.ModelLabel(model) : I18n.T("未申报模型"), 13, "B.Text", FontWeights.SemiBold));
                if (model != "" && Identities.ModelLabel(model) != model) body.Children.Add(Ui.Text(model, 10.5, "B.Muted", mono: true));
                if (J.Str(session, "effort") is var effort && effort != "") body.Children.Add(Ui.Text(I18n.T("思考强度 {effort}", "effort", effort), 11, "B.Text2", margin: new Thickness(0, 2, 0, 0)));
                var client = Identities.ClientName(J.Str(entry.Link, "runtime") is var runtime && runtime != "" ? runtime : who.Kind);
                var place = string.Join(" · ", new[] { J.Str(session, "userDisplayName") is var user && user != "" ? user : J.Str(session, "username"), J.Str(session, "deviceName"), client }.Where(s => s != ""));
                if (place != "") body.Children.Add(Ui.Text(place, 12, "B.Text2", margin: new Thickness(0, 8, 0, 0)));
                if (entry.Live && J.Str(session, "task") is var task && task != "") body.Children.Add(Ui.Text(task, 12, "B.Muted", margin: new Thickness(0, 6, 0, 0)));
            }
            else if (who.Person)
            {
                var person = J.Objs(data, "people").FirstOrDefault(p => J.Str(p, "id") == string.Join(":", id.Split(':').Take(2)));
                var devices = string.Join(" · ", J.Objs(person, "devices").Select(d => J.Str(d, "name")));
                if (devices != "") body.Children.Add(Ui.Text(devices, 12, "B.Text2"));
            }
            var actions = new WrapPanel { Margin = new Thickness(0, 12, 0, 0) };
            Button Add(Button button) { button.Margin = new Thickness(0, 0, 6, 6); actions.Children.Add(button); return button; }
            if (id != MyAuthor() && Access()["edit"])
            {
                Add(Ui.Button("SecondaryButton", "@ 通知", "at-sign", (s, a) => { whoCard.IsOpen = false; NotifyFromAvatar(id); }, compact: true));
                Add(Ui.Button("SecondaryButton", "调度", "list-checks", (s, a) => { whoCard.IsOpen = false; NotifyFromAvatar(id, "request"); }, compact: true));
            }
            if (entry != null)
            {
                Add(Ui.Button("SecondaryButton", "模型历史", "history", (s, a) => { whoCard.IsOpen = false; ShowModelHistory(id); }, compact: true));
                Add(Ui.Button("SecondaryButton", "查看详情", "panel-right", (s, a) => { whoCard.IsOpen = false; selectedSession = J.Str(entry.Latest, "id"); SelectTab("agents"); RenderAgents(); }, compact: true));
            }
            if (actions.Children.Count > 0) body.Children.Add(actions);
            var card = new Border { Child = body, Padding = new Thickness(16), CornerRadius = new CornerRadius(12), BorderThickness = new Thickness(1), Effect = new System.Windows.Media.Effects.DropShadowEffect { BlurRadius = 24, ShadowDepth = 6, Opacity = 0.35 } };
            card.SetResourceReference(Border.BackgroundProperty, "B.Surface");
            card.SetResourceReference(Border.BorderBrushProperty, "B.LineStrong");
            AutomationProperties.SetAutomationId(card, "WhoCard");
            if (whoCard != null) whoCard.IsOpen = false;
            whoCard = new Popup { Child = card, PlacementTarget = anchor, Placement = PlacementMode.Bottom, StaysOpen = false, AllowsTransparency = true, PopupAnimation = PopupAnimation.Fade, Margin = new Thickness(8) };
            whoCard.KeyDown += (s, a) => { if (a.Key == Key.Escape) whoCard.IsOpen = false; };
            whoCard.IsOpen = true;
        }
    }
}
