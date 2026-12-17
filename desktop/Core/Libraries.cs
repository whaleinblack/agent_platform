using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;

namespace AgentDesk.Core
{
    // Microsoft's WebView2 libraries and the interface of the speech engine (desktop\Libraries) travel inside AgentDesk.exe: an installed version only
    // takes the program files it already knows from an update, so a library beside the program would never arrive.
    static class Libraries
    {
        static readonly Dictionary<string, Assembly> loaded = new Dictionary<string, Assembly>();
        public static void Register() => AppDomain.CurrentDomain.AssemblyResolve += (s, e) =>
        {
            var name = new AssemblyName(e.Name).Name;
            if (name != "Microsoft.Web.WebView2.Core" && name != "Microsoft.Web.WebView2.Wpf" && name != "sherpa-onnx") return null;
            lock (loaded) return loaded.TryGetValue(name, out var known) ? known : loaded[name] = Assembly.Load(Read(name + ".dll"));
        };
        static byte[] Read(string file)
        {
            using var source = typeof(Libraries).Assembly.GetManifestResourceStream(file);
            using var memory = new MemoryStream();
            source.CopyTo(memory);
            return memory.ToArray();
        }
        // Windows loads native code only from a file.
        public static void Unpack(string file, string folder)
        {
            var content = Read(file);
            var target = Path.Combine(folder, file);
            if (File.Exists(target) && File.ReadAllBytes(target).SequenceEqual(content)) return;
            Directory.CreateDirectory(folder);
            File.WriteAllBytes(target, content);
        }
    }
}
