using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using AgentDesk.Controls;
using AgentDesk.Core;

namespace AgentDesk.Views
{
    // Session detail card (.session-detail): header, task, progress, times, declared/claimed files, conflicts, handoff.
    public static class DetailView
    {
        public static FrameworkElement Build(Dictionary<string, object> agent, Func<string, Who> person, string statusName, string origin, string progress, Action close, Button extra = null)
        {
            var who = person(J.Str(agent, "agentId"));
            var root = new Grid();
            var edge = new Border { Height = 2, CornerRadius = new CornerRadius(2), VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(-4, -21, -4, 0), Effect = Ui.Glow("C.Blue", 14, .5) };
            var gradient = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 0) };
            foreach (var (key, offset) in new[] { ("C.Orange", 0.0), ("C.Blue", .55), ("C.Mint", 1.0) })
                gradient.GradientStops.Add(new GradientStop(Application.Current.TryFindResource(key) is Color c ? c : Colors.Gray, offset));
            edge.Background = gradient;
            root.Children.Add(edge);
            var body = new StackPanel();
            root.Children.Add(body);

            var header = new DockPanel();
            var closeButton = Ui.IconButton("x", "关闭详情", (s, e) => close());
            DockPanel.SetDock(closeButton, Dock.Right);
            closeButton.VerticalAlignment = VerticalAlignment.Top;
            header.Children.Add(closeButton);
            if (extra != null) { DockPanel.SetDock(extra, Dock.Right); header.Children.Add(extra); }
            var title = new StackPanel();
            var name = new WrapPanel();
            name.Children.Add(new AgentAvatar { Who = who, Size = 26, Margin = new Thickness(0, 0, 9, 0) });
            var heading = Ui.Text(who.Name, 15, "B.Text", FontWeights.SemiBold, new Thickness(0, 0, 10, 0));
            heading.VerticalAlignment = VerticalAlignment.Center;
            name.Children.Add(heading);
            name.Children.Add(Ui.Badge(J.Str(agent, "status"), statusName));
            title.Children.Add(name);
            title.Children.Add(Ui.Text(J.Str(agent, "agentId"), 11, "B.Muted", margin: new Thickness(0, 6, 0, 0), mono: true));
            title.Children.Add(Ui.Text(J.Str(agent, "id"), 11, "B.Muted", margin: new Thickness(0, 4, 0, 0), mono: true));
            if (origin != "")
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 4, 0, 0) };
                var icon = new Icon { Kind = "monitor", Size = 12 };
                icon.SetResourceReference(Icon.ForegroundProperty, "B.Blue");
                row.Children.Add(icon);
                row.Children.Add(Ui.Text(origin, 11, "B.Muted", margin: new Thickness(5, 0, 0, 0)));
                title.Children.Add(row);
            }
            header.Children.Add(title);
            body.Children.Add(header);
            body.Children.Add(Ui.Text(J.Str(agent, "task"), 13, "B.Text", margin: new Thickness(0, 16, 0, 16)));
            body.Children.Add(Ui.Text(progress, 12, "B.Text2", margin: new Thickness(0, 0, 0, 15)));

            var times = new WrapPanel();
            void Time(string key, string field)
            {
                if (field == "endedAt" && J.Str(agent, field) == "") return;
                times.Children.Add(Ui.Text(I18n.T(key) + " " + Format.Date(J.Time(agent, field)), 11, "B.Muted", margin: new Thickness(0, 0, 24, 8), wrap: false));
            }
            Time("心跳", "lastHeartbeatAt");
            Time("最近活动", "lastActivityAt");
            Time("租约到期", "leaseExpiresAt");
            Time("结束", "endedAt");
            var timesBox = new Border { BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(0, 0, 0, 7), Margin = new Thickness(0, 0, 0, 15), Child = times };
            timesBox.SetResourceReference(Border.BorderBrushProperty, "B.Line");
            body.Children.Add(timesBox);

            var files = new Grid();
            files.ColumnDefinitions.Add(new ColumnDefinition());
            files.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(18) });
            files.ColumnDefinitions.Add(new ColumnDefinition());
            var declared = FileList(I18n.T("声明文件") + " · " + J.Arr(agent, "files").Count(), J.Strs(agent, "files"));
            var claimed = FileList(I18n.T("当前申领") + " · " + J.Arr(agent, "claimedFiles").Count(), J.Strs(agent, "claimedFiles"));
            Grid.SetColumn(claimed, 2);
            files.Children.Add(declared);
            files.Children.Add(claimed);
            body.Children.Add(files);

            var conflicts = J.Objs(agent, "conflicts").ToList();
            body.Children.Add(Ui.Text(I18n.T("冲突会话") + " · " + conflicts.Count, 11, "B.Muted", FontWeights.SemiBold, new Thickness(0, 18, 0, 10)));
            if (conflicts.Count == 0) body.Children.Add(Ui.Text(I18n.T("无文件冲突"), 12, "B.Muted"));
            foreach (var conflict in conflicts)
            {
                var item = new StackPanel { Margin = new Thickness(12, 2, 0, 2) };
                item.Children.Add(Ui.Text(person(J.Str(conflict, "agentId")).Name, 12, "B.Danger", FontWeights.SemiBold));
                item.Children.Add(Ui.Text(J.Str(conflict, "sessionId"), 11, "B.Muted"));
                foreach (var file in J.Strs(conflict, "files")) item.Children.Add(Ui.Text(file, 12, "B.Danger", margin: new Thickness(0, 4, 0, 0), mono: true));
                var box = new Border { BorderThickness = new Thickness(2, 0, 0, 0), Margin = new Thickness(0, 0, 0, 12), Child = item, Effect = Ui.Glow("C.Danger", 12, .4) };
                box.SetResourceReference(Border.BorderBrushProperty, "B.Danger");
                body.Children.Add(box);
            }
            if (J.Str(agent, "summary") != "")
            {
                var summary = new StackPanel();
                summary.Children.Add(Ui.Text(I18n.T("交接说明"), 11, "B.Muted", FontWeights.SemiBold));
                summary.Children.Add(Ui.Text(J.Str(agent, "summary"), 13, "B.Text", margin: new Thickness(0, 8, 0, 0)));
                var box = new Border { BorderThickness = new Thickness(0, 1, 0, 0), Padding = new Thickness(0, 15, 0, 0), Margin = new Thickness(0, 15, 0, 0), Child = summary };
                box.SetResourceReference(Border.BorderBrushProperty, "B.Line");
                body.Children.Add(box);
            }
            return root;
        }

        static FrameworkElement FileList(string heading, IEnumerable<string> files)
        {
            var panel = new StackPanel();
            panel.Children.Add(Ui.Text(heading, 11, "B.Muted", FontWeights.SemiBold, new Thickness(0, 0, 0, 10)));
            var any = false;
            foreach (var file in files)
            {
                any = true;
                var row = new DockPanel { Margin = new Thickness(0, 0, 0, 5) };
                var icon = new Icon { Kind = "file-code", Size = 12, Margin = new Thickness(0, 3, 6, 0), VerticalAlignment = VerticalAlignment.Top };
                icon.SetResourceReference(Icon.ForegroundProperty, "B.Blue");
                row.Children.Add(icon);
                row.Children.Add(Ui.Text(file, 12, "B.Text2", mono: true));
                panel.Children.Add(row);
            }
            if (!any) panel.Children.Add(Ui.Text(I18n.T("无"), 12, "B.Muted"));
            return panel;
        }
    }
}
