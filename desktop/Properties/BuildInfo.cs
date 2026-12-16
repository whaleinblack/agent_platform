using System.Reflection;

// One version for the app and its update helper; the update manifest's "version" must equal it.
[assembly: AssemblyVersion(AgentDesk.BuildInfo.Version)]
[assembly: AssemblyFileVersion(AgentDesk.BuildInfo.Version)]
[assembly: AssemblyProduct("AgentDesk")]

namespace AgentDesk
{
    public static class BuildInfo
    {
        public const string Version = "0.4.1";
    }
}
