using System.Collections.Generic;
using AgentDesk.Panels;

namespace AgentDesk
{
    // Roadmap and rules tabs are code-built panels; they are rebuilt when the language changes.
    public partial class MainWindow
    {
        RulesPanel rulesPanel;
        RoadmapPanel roadmapPanel;
        public Dictionary<string, object> CurrentSnapshot => Snapshot();

        partial void RenderPanels()
        {
            if (Api == null) return;
            if (rulesPanel == null || rulesLanguage != Core.I18n.Language)
            {
                rulesLanguage = Core.I18n.Language;
                PanelRules.Content = rulesPanel = new RulesPanel(this);
                PanelRoadmap.Content = roadmapPanel = new RoadmapPanel(this);
            }
            var signedIn = Api.Token != "";
            rulesPanel.Render(selectedId, tab == "rules", signedIn);
            roadmapPanel.Render(selectedId, Snapshot(), signedIn, tab == "roadmap", Access());
        }
        string rulesLanguage;
    }
}
