using System.Reflection;

// One version for the app and its update helper; the update manifest's "version" must equal it.
[assembly: AssemblyVersion(AgentDesk.BuildInfo.Version)]
[assembly: AssemblyFileVersion(AgentDesk.BuildInfo.Version)]
[assembly: AssemblyProduct("AgentDesk")]

namespace AgentDesk
{
    public static class BuildInfo
    {
#if OLD_VERSION
        // For the check of automatic updates (tests\auto-update.ps1).
        public const string Version = "0.0.1";
#else
        public const string Version = "0.8.0";
#endif
    }
}
