using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Web.Script.Serialization;

namespace AgentDesk.Core
{
    // JSON via the framework's serializer: objects become Dictionary<string, object>, arrays object[].
    public static class Json
    {
        // One per call: answers are parsed outside the window's thread.
        static JavaScriptSerializer Serializer => new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 256 };
        public static object Parse(string text) => string.IsNullOrWhiteSpace(text) ? null : Serializer.DeserializeObject(text);
        public static string Write(object value) => Serializer.Serialize(value);
    }

    // Null-tolerant accessors over parsed JSON, mirroring how the web client reads optional fields.
    public static class J
    {
        public static object Get(object source, string key) => source is IDictionary<string, object> map && map.TryGetValue(key, out var value) ? value : null;
        public static Dictionary<string, object> Obj(object source, string key) => Get(source, key) as Dictionary<string, object>;
        public static string Str(object source, string key) => Get(source, key) switch { null => "", string text => text, IConvertible value => value.ToString(CultureInfo.InvariantCulture), var other => other.ToString() };
        public static bool Bool(object source, string key) => Get(source, key) is bool value && value;
        public static double? Num(object source, string key) => Get(source, key) is IConvertible value && !(value is string) && !(value is bool) ? value.ToDouble(CultureInfo.InvariantCulture) : (double?)null;
        public static IEnumerable<object> Arr(object source, string key) => Get(source, key) is object[] items ? items : Enumerable.Empty<object>();
        public static IEnumerable<Dictionary<string, object>> Objs(object source, string key) => Arr(source, key).OfType<Dictionary<string, object>>();
        public static IEnumerable<string> Strs(object source, string key) => Arr(source, key).Select(item => item?.ToString() ?? "");
        public static DateTime? Time(object source, string key) => Stamp(Str(source, key));
        public static DateTime? Stamp(string text) => DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var value) ? value : (DateTime?)null;
    }
}
