using System;
using System.Collections.Generic;
using System.Windows;
using AgentDesk.Panels;

namespace AgentDesk
{
    // Roadmap and rules tabs are code-built panels; they are rebuilt when the language changes.
    public partial class MainWindow
    {
        RulesPanel rulesPanel;
        RoadmapPanel roadmapPanel;
        public Dictionary<string, object> CurrentSnapshot => Snapshot();
        // For the page of the roadmap: something lies over the window, or its size changed.
        public event Action PageChanged;
        public bool Covered => DialogLayer.IsVisible || PictureLayer.IsVisible;
        public double RoomBelow(FrameworkElement element) => MainScroll.ActualHeight - element.TranslatePoint(new Point(), MainScroll).Y - MainScroll.VerticalOffset;
        public void ScrollPage(double delta) => MainScroll.ScrollToVerticalOffset(MainScroll.VerticalOffset + delta);
        void InitializePanels()
        {
            DialogLayer.IsVisibleChanged += (s, e) => PageChanged?.Invoke();
            PictureLayer.IsVisibleChanged += (s, e) => PageChanged?.Invoke();
            MainScroll.SizeChanged += (s, e) => Dispatcher.BeginInvoke(new Action(() => PageChanged?.Invoke()), System.Windows.Threading.DispatcherPriority.Loaded);
        }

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
