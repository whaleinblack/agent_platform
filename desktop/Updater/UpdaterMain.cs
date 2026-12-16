using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using AgentDesk.Core;

// AgentDesk.Updater.exe <plan.json>: waits for the app to exit, swaps the program files (rolling back on
// failure) and starts the new version.
static class UpdaterMain
{
    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        if (args.Length != 1) return 1;
        var installed = false;
        UpdatePlan plan = null;
        try
        {
            plan = UpdateFiles.Load(Path.GetFullPath(args[0]));
            UpdateFiles.WaitForExit(plan);
            UpdateFiles.Apply(plan);
            installed = true;
            Open(plan);
            return 0;
        }
        catch (Exception error)
        {
            // Nobody is watching an automatic update: the restored version opens again and offers the update in its settings.
            if (plan?.Auto == true && !installed) try { Open(plan); return 2; } catch (System.ComponentModel.Win32Exception) { }
            MessageBox.Show(error.Message + (installed ? "\n\n更新已安装，但无法自动重新打开。请手动打开 AgentDesk.exe。" : "\n\n原程序未改动，可以重新打开 AgentDesk.exe。"), "Agent 协调台更新", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 2;
        }
    }
    static void Open(UpdatePlan plan) => Process.Start(new ProcessStartInfo(Path.Combine(plan.Root, "AgentDesk.exe"), plan.Minimized ? "--minimized" : "") { UseShellExecute = true, WorkingDirectory = plan.Root });
}
