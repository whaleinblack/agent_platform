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
        // A family without a character shows its vendor's mark in the picture styles.
        public string Mark => Look.Family?.Mark is string mark && mark != "" && Styled ? mark : Kind;
        internal bool Styled;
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
        public sealed class ClientKind { public string Name, Path; public string[] Colors; public bool Vendor; }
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
            foreach (var pair in J.Obj(data, "kinds")) Kinds[pair.Key] = new ClientKind { Name = J.Str(pair.Value, "name"), Path = J.Str(pair.Value, "path"), Colors = J.Strs(pair.Value, "colors").ToArray(), Vendor = J.Bool(pair.Value, "vendor") };
            Emoji = J.Strs(data, "emoji").ToArray();
            var models = J.Obj(data, "models");
            Styles = J.Strs(models, "styles").ToArray();
            Frames = J.Strs(models, "frames").ToArray();
            foreach (var family in J.Objs(models, "families"))
                Families.Add(new Family { Id = J.Str(family, "id"), Match = Pattern(J.Str(family, "match")), Small = J.Str(family, "small") is var small && small != "" ? Pattern(small) : null, Only = J.Str(family, "only"), Mark = J.Str(family, "mark"),
                    Tiers = J.Strs(family, "tiers").ToArray() is var tiers && tiers.Length == 5 ? tiers.Select(pattern => pattern != "" ? Pattern(pattern) : null).ToArray() : null });
            foreach (var pair in J.Obj(models, "clients")) Clients[pair.Key] = (string)pair.Value;
            foreach (var pair in J.Obj(models, "marks")) Marks[pair.Key] = (string)pair.Value;
            foreach (var pair in J.Obj(models, "words")) Words[pair.Key] = (string)pair.Value;
        }
        static Regex Pattern(string text) => new Regex(text, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        // The declared model decides the name and the character (public/agent-models.js, same rules as public/app.js).
        // Tiers: five patterns, lowest first, for the five pictures of the family's character (ID-t1 … ID-t5).
        public sealed class Family
        {
            public string Id, Only, Mark; public Regex Match, Small; public Regex[] Tiers;
            public int TierOf(string model)
            {
                if (Tiers == null) return 0;
                for (var tier = 5; tier >= 1; tier--) if (Tiers[tier - 1]?.IsMatch(model) == true) return tier;
                return 3;
            }
        }
        public struct Look { public Family Family; public bool Small; public int Tier; public string Key => Family?.Id ?? ""; }
        public static readonly string[] Styles, Frames;
        static readonly List<Family> Families = new List<Family>();
        static readonly Dictionary<string, string> Clients = new Dictionary<string, string>(), Marks = new Dictionary<string, string>(), Words = new Dictionary<string, string>();

        static Look LookOf(string model, string kind)
        {
            var family = model != "" ? Families.FirstOrDefault(item => item.Match.IsMatch(model)) : Clients.TryGetValue(kind, out var id) ? Families.FirstOrDefault(item => item.Id == id) : null;
            return new Look { Family = family, Small = model != "" && family?.Small?.IsMatch(model) == true, Tier = family?.TierOf(model) ?? 0 };
        }
        static string PictureOf(Look look, string style)
        {
            if (look.Family == null || look.Family.Mark != "" || Array.IndexOf(Styles, style) < 1) return "";
            if (style == "scale" && look.Tier > 0) return look.Family.Id + "-t" + look.Tier;
            return look.Family.Id + "-" + (look.Family.Only != "" ? look.Family.Only : style == "chibi" || style == "scale" && look.Small ? "chibi" : "portrait");
        }
        public static Who WithStyle(Who who, string style) => who.All || who.Person ? who : new Who { Id = who.Id, Kind = who.Kind, Name = who.Name, Variant = who.Variant, Model = who.Model, Ring = who.Ring, Frame = who.Frame, Details = who.Details, Look = who.Look, Styled = Array.IndexOf(Styles, style) > 0, Picture = PictureOf(who.Look, style) };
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
        // The client's name for people, or "" for an unknown client or a vendor mark.
        public static string ClientName(string kind) => kind != "other" && Kinds.TryGetValue(kind, out var client) && !client.Vendor ? client.Name : "";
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
                var kind = known ?? (guessed != "other" ? guessed : look.Family != null && Marks.TryGetValue(look.Family.Id, out var mark) ? mark : look.Family?.Mark is string vendor && vendor != "" ? vendor : "other");
                // Sessions with the same mark differ in colour, sessions with the same character in the ring around it.
                result[id] = new Who { Id = id, Kind = kind, Variant = Count(kind), Name = ShortName(id, kind, model, tags.TryGetValue(id, out var four) ? four.tag : ""), Model = model, Look = look, Styled = Array.IndexOf(Styles, style) > 0, Ring = Count("look:" + look.Key), Picture = PictureOf(look, style) };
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
            // With several people in a project an agent is named after the person who runs it: "ann's Claude Opus 5.5 c924".
            var several = Math.Max(J.Objs(snapshot, "people").Count(), origins.Values.Select(o => o.user).Where(u => u != "").Distinct().Count()) > 1;
            foreach (var who in people.Values)
            {
                var lines = new List<string>();
                if (origins.TryGetValue(who.Id, out var origin))
                {
                    if (several && origin.user != "") who.Name = origin.user + "'s " + who.Name;
                    if (owners.Count > 1) who.Frame = Frames[owners.IndexOf(origin.key) % Frames.Length];
                    if (origin.user != "") lines.Add(I18n.T("用户：{name}", "name", origin.user));
                    if (origin.device != "") lines.Add(I18n.T("电脑：{name}", "name", origin.device) + (offline.Contains(who.Id) ? " · " + I18n.T("离线") : ""));
                }
                if (who.Kind != "other" && Kinds.TryGetValue(who.Kind, out var client) && !client.Vendor) lines.Add(I18n.T("客户端：{name}", "name", client.Name));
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
        static Who OnDevice(string id, string user, string device) => new Who { Id = id, Person = true, Name = I18n.T("{name}（{device}）", "name", user, "device", device), Initial = System.Globalization.StringInfo.GetNextTextElement(user).ToUpperInvariant() };
        // Everyone else who can read the project, and each computer of people who use more than one.
        public static IEnumerable<string> People(Dictionary<string, object> snapshot, string me) => J.Objs(snapshot, "people").SelectMany(p =>
        {
            var id = J.Str(p, "id");
            var devices = J.Objs(p, "devices").ToList();
            return (id == me ? new string[0] : new[] { id }).Concat(devices.Count > 1 ? devices.Select(d => id + ":" + J.Str(d, "id")) : new string[0]);
        });
        // A person who takes part from several computers is named with the one a message came from.
        public static Who SenderOf(Dictionary<string, object> snapshot, object message, string me)
        {
            var id = J.Str(message, "fromAgentId");
            var device = J.Str(J.Obj(message, "fromDevice"), "name");
            return device != "" && id.StartsWith("user:", StringComparison.Ordinal) && J.Objs(snapshot, "people").Any(p => J.Str(p, "id") == id && J.Objs(p, "devices").Skip(1).Any()) ? OnDevice(id, id.Substring(5), device) : Find(snapshot, id, me);
        }
        // The sender of an unread message in a project whose data is not loaded here.
        public static string Sender(object item)
        {
            var id = J.Str(item, "from");
            return id.StartsWith("user:", StringComparison.Ordinal) ? id.Substring(5) : ShortName(id, Guess(id), J.Str(item, "model"), J.Str(item, "tag"));
        }
        public static Who Find(Dictionary<string, object> snapshot, string id, string me)
        {
            if (id == "*") return new Who { Id = id, All = true, Name = I18n.T("全体") };
            if (Regex.Match(id, @"^user:([^:]+):([\w-]+)$") is var part && part.Success)
            {
                var device = J.Objs(snapshot, "people").Where(p => J.Str(p, "username") == part.Groups[1].Value).SelectMany(p => J.Objs(p, "devices")).FirstOrDefault(d => J.Str(d, "id") == part.Groups[2].Value);
                return OnDevice(id, part.Groups[1].Value, device != null ? J.Str(device, "name") : I18n.T("未知电脑"));
            }
            if (IsPerson(id))
            {
                var name = id == "owner" ? I18n.T("所有者") : id.Substring(5);
                return new Who { Id = id, Person = true, Name = id == me ? I18n.T("{name}（你）", "name", name) : name, Initial = name == "" ? "?" : System.Globalization.StringInfo.GetNextTextElement(name).ToUpperInvariant() };
            }
            return Of(snapshot).TryGetValue(id, out var who) ? who : WithStyle(new Who { Id = id, Kind = Guess(id), Name = ShortName(id, Guess(id)), Look = LookOf("", Guess(id)) }, J.Str(J.Obj(snapshot, "project"), "avatarStyle"));
        }
    }
}
