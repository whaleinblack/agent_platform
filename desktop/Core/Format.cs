using System;
using System.Globalization;

namespace AgentDesk.Core
{
    // Date and duration text matching the web client's Intl formats.
    public static class Format
    {
        public static string Date(DateTime? value) => value is DateTime time ? time.ToLocalTime().ToString("MM/dd HH:mm:ss", I18n.Culture) : I18n.T("未知时间");
        public static string Size(long bytes) => bytes < 1024 ? bytes + " B" : bytes < 1048576 ? Math.Round(bytes / 1024.0) + " KB" : (bytes / 1048576.0).ToString("0.0", CultureInfo.InvariantCulture) + " MB";
        public static string Time(DateTime value) => value.ToLocalTime().ToString("HH:mm:ss", I18n.Culture);

        public static string Relative(DateTime? value)
        {
            if (!(value is DateTime time)) return I18n.T("未记录");
            var seconds = Math.Max(0, (int)Math.Floor((DateTime.UtcNow - time).TotalSeconds));
            if (seconds < 5) return I18n.T("刚刚");
            var (amount, unit) = seconds < 60 ? (seconds, 0) : seconds < 3600 ? (seconds / 60, 1) : seconds < 86400 ? (seconds / 3600, 2) : (seconds / 86400, 3);
            return I18n.Language switch
            {
                "ja" => amount + new[] { " 秒前", " 分前", " 時間前", " 日前" }[unit],
                "en" => amount + new[] { " second", " minute", " hour", " day" }[unit] + (amount == 1 ? "" : "s") + " ago",
                _ => amount + new[] { "秒钟前", "分钟前", "小时前", "天前" }[unit]
            };
        }

        public static string Duration(double? ms)
        {
            if (!(ms is double value)) return I18n.T("未设置");
            return value >= 60000 && value % 60000 == 0 ? I18n.T("{n} 分钟", "n", value / 60000) : I18n.T("{n} 秒", "n", value / 1000);
        }
    }
}
