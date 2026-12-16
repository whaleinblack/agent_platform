using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.RegularExpressions;

namespace AgentDesk.Core
{
    // One participant as people see it: client avatar, short name, and a colour that differs between sessions of the same client.
    public sealed class Who : IEquatable<Who>
    {
        public string Id { get; set; } = "";
        public string Kind { get; set; } = "other";
        public string Name { get; set; } = "";
        public string Initial { get; set; } = "";
        public int Variant { get; set; }
        public string Model { get; set; } = "";
        // The character picture for the project's avatar style, or "" for the client's mark; Ring tells equal characters apart.
        public string Picture { get; set; } = "";
        public int Ring { get; set; }
        // Colour of the user and computer behind the agent, "" while a project has only one; Details are the lines of the tooltip.
        public string Frame { get; set; } = "";
        public string Details { get; set; } = "";
        internal Identities.Look Look;
        public bool All { get; set; }
        public bool Person { get; set; }
        public string Mention => "@" + Name;
        public string Tip => All || Person ? Name : Details != "" ? Name + "\n" + Details : string.Join(" · ", new[] { Name, Model, Kind != "other" && Identities.Kinds.TryGetValue(Kind, out var client) ? client.Name : "", Id }.Where(part => part != ""));
        public string Detail => All ? "" : Id;
        public bool Equals(Who o) => o != null && Id == o.Id && Kind == o.Kind && Variant == o.Variant && Name == o.Name && Model == o.Model && Picture == o.Picture && Ring == o.Ring && Frame == o.Frame && Details == o.Details;
        public override bool Equals(object o) => Equals(o as Who);
        public override int GetHashCode() => (Id + "\n" + Kind + "\n" + Variant + "\n" + Name).GetHashCode();
        public override string ToString() => Name;
    }

    // Port of the identity helpers in public/app.js; the icons, names, colours and emoji come from public/agent-icons.js.
    public static class Identities
    {
        public sealed class ClientKind { public string Name, Path; public string[] Colors; }
        public static readonly Dictionary<string, ClientKind> Kinds = new Dictionary<string, ClientKind>();
        public static readonly string[] Emoji;
        static readonly ConditionalWeakTable<object, Dictionary<string, Who>> Cache = new ConditionalWeakTable<object, Dictionary<string, Who>>();
        static readonly (string kind, Regex pattern)[] Named = new[] { ("codex", "codex"), ("claude", "claude"), ("antigravity", "antigravity|gemini"), ("deepseek", @"deepseek|\bdsh\b|^session-"), ("copilot", "copilot"), ("cursor", "cursor") }
            .Select(entry => (entry.Item1, new Regex(entry.Item2, RegexOptions.IgnoreCase))).ToArray();

        static Identities()
        {
            using var stream = typeof(Identities).Assembly.GetManifestResourceStream("agent-icons.json");
            using var reader = new StreamReader(stream, Encoding.UTF8);
            var data = Json.Parse(reader.ReadToEnd());
            foreach (var pair in J.Obj(data, "kinds")) Kinds[pair.Key] = new ClientKind { Name = J.Str(pair.Value, "name"), Path = J.Str(pair.Value, "path"), Colors = J.Strs(pair.Value, "colors").ToArray() };
            Emoji = J.Strs(data, "emoji").ToArray();
            var models = J.Obj(data, "models");
            Styles = J.Strs(models, "styles").ToArray();
            Frames = J.Strs(models, "frames").ToArray();
            foreach (var family in J.Objs(models, "families"))
                Families.Add(new Family { Id = J.Str(family, "id"), Match = Pattern(J.Str(family, "match")), Chibi = J.Str(family, "chibi"), Portrait = J.Str(family, "portrait"), Tiers = J.Objs(family, "tiers").Select(tier => new Tier { Match = Pattern(J.Str(tier, "match")), Chibi = J.Str(tier, "chibi"), Portrait = J.Str(tier, "portrait"), Small = J.Bool(tier, "small") }).ToArray() });
            foreach (var pair in J.Obj(models, "clients")) Clients[pair.Key] = (string)pair.Value;
            foreach (var pair in J.Obj(models, "marks")) Marks[pair.Key] = (string)pair.Value;
            foreach (var pair in J.Obj(models, "words")) Words[pair.Key] = (string)pair.Value;
        }
        static Regex Pattern(string text) => new Regex(text, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        // The declared model decides the name and the character (public/agent-models.js, same rules as public/app.js).
        public sealed class Tier { public Regex Match; public string Chibi, Portrait; public bool Small; }
        public sealed class Family { public string Id, Chibi, Portrait; public Regex Match; public Tier[] Tiers; }
        public struct Look { public Family Family; public Tier Tier; public string Key => (Family?.Id ?? "") + "/" + (Tier?.Portrait ?? ""); }
        public static readonly string[] Styles, Frames;
        static readonly List<Family> Families = new List<Family>();
        static readonly Dictionary<string, string> Clients = new Dictionary<string, string>(), Marks = new Dictionary<string, string>(), Words = new Dictionary<string, string>();

        static Look LookOf(string model, string kind)
        {
            var family = model != "" ? Families.FirstOrDefault(item => item.Match.IsMatch(model)) : Clients.TryGetValue(kind, out var id) ? Families.FirstOrDefault(item => item.Id == id) : null;
            return new Look { Family = family, Tier = model != "" ? family?.Tiers.FirstOrDefault(item => item.Match.IsMatch(model)) : null };
        }
        static string PictureOf(Look look, string style)
        {
            if (look.Family == null || Array.IndexOf(Styles, style) < 1) return "";
            var chibi = !string.IsNullOrEmpty(look.Tier?.Chibi) ? look.Tier.Chibi : look.Family.Chibi;
            return style == "chibi" || style == "scale" && look.Tier?.Small == true ? chibi : look.Tier?.Portrait ?? look.Family.Portrait;
        }
        public static Who WithStyle(Who who, string style) => who.All || who.Person ? who : new Who { Id = who.Id, Kind = who.Kind, Name = who.Name, Variant = who.Variant, Model = who.Model, Ring = who.Ring, Frame = who.Frame, Details = who.Details, Look = who.Look, Picture = PictureOf(who.Look, style) };
        // A model as it would appear in a project with this style, for the choices in project settings.
        public static Who Sample(string model, string kind, string style) { var look = LookOf(model, kind); return new Who { Id = model + kind, Kind = kind, Name = "", Look = look, Picture = PictureOf(look, style) }; }

        // vendor/some-model-5-5-20260101 reads as "Some Model 5.5"; a name written for people stays as it is.
        public static string ModelLabel(string model)
        {
            if (Regex.IsMatch(model, @"\s|[A-Z]")) return model;
            var text = Regex.Replace(Regex.Replace(Regex.Replace(Regex.Replace(model, "^.*/", ""), @"\[.*\]$", ""), @"[-@](20\d{6}|20\d\d-\d\d-\d\d)$", ""), "-latest$", "");
            var words = new List<string>();
            foreach (var part in Regex.Split(text, "[-_ ]+").Where(part => part != ""))
            {
                var number = Regex.IsMatch(part, @"^\d+(\.\d+)*$");
                if (number && words.Count > 0 && Regex.IsMatch(words[words.Count - 1], @"^[\d.]+$") && part.Length < 3) words[words.Count - 1] += "." + part;
                else words.Add(Words.TryGetValue(part, out var word) ? word : number ? part : char.ToUpperInvariant(part[0]) + part.Substring(1));
            }
            var label = Regex.Replace(string.Join(" ", words), @"^(GPT|GLM) (?=\d)", "$1-");
            return label == "" ? model : label;
        }

        // Older sessions are recognised by the form of their ID where that is certain.
        static string Guess(string id)
        {
            foreach (var (kind, pattern) in Named) if (pattern.IsMatch(id)) return kind;
            return Regex.IsMatch(id, "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-", RegexOptions.IgnoreCase) ? "codex" : "other";
        }
        // Everyone is MODEL last4. An ID without a UUID gets its four characters from the platform (tag).
        static string ShortName(string id, string kind, string model = "", string tag = "")
        {
            var client = model != "" ? ModelLabel(model) : Kinds.TryGetValue(kind, out var entry) ? entry.Name : "Agent";
            if (Regex.IsMatch(id, "[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{16}", RegexOptions.IgnoreCase)) return client + " " + id.Substring(id.Length - 4);
            if (tag != "" && (model != "" || kind != "other")) return client + " " + tag;
            return model == "" && (kind == "other" || id.IndexOf(kind, StringComparison.OrdinalIgnoreCase) >= 0) ? id : client + " " + id;
        }
        static bool IsPerson(string id) => id == "owner" || id.StartsWith("user:", StringComparison.Ordinal);

        // Colours follow the order in which sessions of one client first appeared, so they stay put while new ones join.
        public static Dictionary<string, Who> Assign(IEnumerable<(string id, string runtime, DateTime at, string model, string tag)> items, string style = "logo")
        {
            var seen = new Dictionary<string, DateTime>();
            var reported = new Dictionary<string, string>();
            var declared = new Dictionary<string, (DateTime at, string model)>();
            var tags = new Dictionary<string, (DateTime at, string tag)>();
            foreach (var (id, runtime, at, model, tag) in items)
            {
                if (id == "" || id == "*" || IsPerson(id)) continue;
                if (runtime != "" && runtime != "other" && Kinds.ContainsKey(runtime)) reported[id] = runtime;
                if (model != "" && (!declared.TryGetValue(id, out var latest) || at >= latest.at)) declared[id] = (at, model);
                if (tag != "" && (!tags.TryGetValue(id, out var marked) || at >= marked.at)) tags[id] = (at, tag);
                if (at != DateTime.MaxValue && (!seen.TryGetValue(id, out var first) || at < first)) seen[id] = at;
            }
            var used = new Dictionary<string, int>();
            var result = new Dictionary<string, Who>();
            foreach (var id in seen.OrderBy(pair => pair.Value).ThenBy(pair => pair.Key, StringComparer.Ordinal).Select(pair => pair.Key))
            {
                int Count(string key) { used.TryGetValue(key, out var index); used[key] = index + 1; return index % 5; }
                var model = declared.TryGetValue(id, out var last) ? last.model : "";
                var guessed = Guess(id);
                var look = LookOf(model, reported.TryGetValue(id, out var known) ? known : guessed);
                var kind = known ?? (guessed != "other" ? guessed : look.Family != null && Marks.TryGetValue(look.Family.Id, out var mark) ? mark : "other");
                // Sessions with the same mark differ in colour, sessions with the same character in the ring around it.
                result[id] = new Who { Id = id, Kind = kind, Variant = Count(kind), Name = ShortName(id, kind, model, tags.TryGetValue(id, out var four) ? four.tag : ""), Model = model, Look = look, Ring = Count("look:" + look.Key), Picture = PictureOf(look, style) };
            }
            return result;
        }
        public static Dictionary<string, Who> Of(Dictionary<string, object> snapshot)
        {
            if (snapshot == null) return new Dictionary<string, Who>();
            return Cache.GetValue(snapshot, _ =>
            {
                DateTime At(object item, string field) => J.Time(item, field) ?? DateTime.MinValue;
                // A link only names the client; it does not make an agent a participant.
                var result = Assign(J.Objs(snapshot, "agentLinks").Select(l => (J.Str(l, "agentId"), J.Str(l, "runtime"), DateTime.MaxValue, "", ""))
                    .Concat(J.Objs(snapshot, "agents").Select(a => (J.Str(a, "agentId"), "", At(a, "joinedAt"), J.Str(a, "model"), J.Str(a, "tag"))))
                    .Concat(J.Objs(snapshot, "messages").SelectMany(m => new[] { (J.Str(m, "fromAgentId"), "", At(m, "createdAt"), "", ""), (J.Str(m, "toAgentId"), "", At(m, "createdAt"), "", "") })), J.Str(J.Obj(snapshot, "project"), "avatarStyle"));
                Describe(snapshot, result);
                return result;
            });
        }
        // Who runs an agent, and where: its latest session, or for an agent without one the computer it is linked to.
        static void Describe(Dictionary<string, object> snapshot, Dictionary<string, Who> people)
        {
            var origins = new Dictionary<string, (string key, string user, string device)>();
            var latest = new Dictionary<string, Dictionary<string, object>>();
            var owners = new List<string>();
            void Own(Dictionary<string, object> item)
            {
                var name = J.Str(item, "username");
                var user = J.Str(item, "userDisplayName") is var display && display != "" ? display : name;
                var device = J.Str(item, "deviceName");
                if (user == "" && device == "") return;
                var key = (name != "" ? name : user) + "\n" + (J.Str(item, "deviceId") is var deviceId && deviceId != "" ? deviceId : device);
                if (!owners.Contains(key)) owners.Add(key);
                origins[J.Str(item, "agentId")] = (key, user, device);
            }
            foreach (var agent in J.Objs(snapshot, "agents").OrderBy(a => J.Time(a, "joinedAt") ?? DateTime.MinValue)) { Own(agent); latest[J.Str(agent, "agentId")] = agent; }
            var offline = new HashSet<string>();
            foreach (var link in J.Objs(snapshot, "agentLinks"))
            {
                var id = J.Str(link, "agentId");
                if (!origins.ContainsKey(id)) Own(link);
                if (origins.TryGetValue(id, out var origin) && origin.device == J.Str(link, "deviceName") && !J.Bool(link, "online")) offline.Add(id);
            }
            foreach (var who in people.Values)
            {
                var lines = new List<string>();
                if (origins.TryGetValue(who.Id, out var origin))
                {
                    if (owners.Count > 1) who.Frame = Frames[owners.IndexOf(origin.key) % Frames.Length];
                    if (origin.user != "") lines.Add(I18n.T("用户：{name}", "name", origin.user));
                    if (origin.device != "") lines.Add(I18n.T("电脑：{name}", "name", origin.device) + (offline.Contains(who.Id) ? " · " + I18n.T("离线") : ""));
                }
                if (who.Kind != "other" && Kinds.TryGetValue(who.Kind, out var client)) lines.Add(I18n.T("客户端：{name}", "name", client.Name));
                if (who.Model != "") lines.Add(I18n.T("模型：{name}", "name", who.Model));
                if (latest.TryGetValue(who.Id, out var session))
                {
                    var status = J.Str(session, "status");
                    lines.Add(I18n.T("状态：{name}", "name", MainWindow.StatusName(status)));
                    var task = J.Str(session, "task");
                    if ((status == "working" || status == "waiting") && task != "") lines.Add(I18n.T("任务：{name}", "name", task.Length > 80 ? task.Substring(0, 80) + "…" : task));
                }
                lines.Add("ID：" + who.Id);
                who.Details = string.Join("\n", lines);
            }
        }
        public static Who Find(Dictionary<string, object> snapshot, string id, string me)
        {
            if (id == "*") return new Who { Id = id, All = true, Name = I18n.T("全体") };
            if (IsPerson(id))
            {
                var name = id == "owner" ? I18n.T("所有者") : id.Substring(5);
                return new Who { Id = id, Person = true, Name = id == me ? I18n.T("{name}（你）", "name", name) : name, Initial = name == "" ? "?" : System.Globalization.StringInfo.GetNextTextElement(name).ToUpperInvariant() };
            }
            return Of(snapshot).TryGetValue(id, out var who) ? who : WithStyle(new Who { Id = id, Kind = Guess(id), Name = ShortName(id, Guess(id)), Look = LookOf("", Guess(id)) }, J.Str(J.Obj(snapshot, "project"), "avatarStyle"));
        }
    }
}
