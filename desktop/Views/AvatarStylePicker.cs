using System;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using AgentDesk.Controls;
using AgentDesk.Core;

namespace AgentDesk.Views
{
    // Four cards with sample avatars, one per style of public/agent-models.js (the web's .avatar-choices).
    public sealed class AvatarStylePicker : UniformGrid
    {
        static readonly (string style, string name, string note)[] Choices =
        {
            ("logo", "应用图标", "客户端的标志"), ("chibi", "Q 版", "每家模型一个 Q 版形象"), ("portrait", "精致立绘", "每家模型一张精细立绘"), ("scale", "按模型等级", "每家模型分五级，从 Q 版到旗舰盛装")
        };
        public string Value { get; private set; }
        public event Action Changed;

        public AvatarStylePicker(string value)
        {
            Value = Array.IndexOf(Identities.Styles, value) >= 0 ? value : "logo";
            Columns = 4;
            Margin = new Thickness(-4, 8, -4, 0);
            var group = "avatars" + Guid.NewGuid().ToString("N");
            foreach (var (style, name, note) in Choices)
            {
                var samples = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 0, 0, 7) };
                foreach (var (model, kind) in new[] { ("claude-haiku-1", "claude"), ("gpt-1-sol", "codex"), ("gemini-1-pro", "antigravity"), ("deepseek-1", "deepseek") })
                    samples.Children.Add(new AgentAvatar { Who = Identities.Sample(model, kind, style), Size = 24, Margin = new Thickness(2, 0, 2, 0) });
                var title = Ui.Text(I18n.T(name), 12, "B.Text", FontWeights.SemiBold);
                var detail = Ui.Text(I18n.T(note), 10, "B.Muted", margin: new Thickness(0, 3, 0, 0));
                title.TextAlignment = detail.TextAlignment = TextAlignment.Center;
                var card = new RadioButton { GroupName = group, IsChecked = style == Value, Margin = new Thickness(4, 0, 4, 0), Content = new StackPanel { Margin = new Thickness(4, 10, 4, 10), Children = { samples, title, detail } } };
                card.SetResourceReference(StyleProperty, "ChoiceCard");
                AutomationProperties.SetAutomationId(card, "Avatar-" + style);
                AutomationProperties.SetName(card, I18n.T(name));
                card.Checked += (s, e) => { Value = style; Changed?.Invoke(); };
                Children.Add(card);
            }
        }
    }
}
