using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace AgentDesk.Core
{
    // Keeps the sign-in session (never the password) across restarts, encrypted for this Windows user with DPAPI.
    public static class SessionStore
    {
        static string PathFor(string origin)
        {
            using var sha = SHA256.Create();
            var name = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(origin))).Replace("-", "").Substring(0, 16);
            return Path.Combine(Settings.Folder, "session-" + name + ".bin");
        }
        public static string Load(string origin)
        {
            try { return Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(PathFor(origin)), Encoding.UTF8.GetBytes(origin), DataProtectionScope.CurrentUser)); }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is CryptographicException) { return ""; }
        }
        public static void Save(string origin, string value)
        {
            try
            {
                Directory.CreateDirectory(Settings.Folder);
                File.WriteAllBytes(PathFor(origin), ProtectedData.Protect(Encoding.UTF8.GetBytes(value), Encoding.UTF8.GetBytes(origin), DataProtectionScope.CurrentUser));
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is CryptographicException) { /* Signing in again next time is the fallback. */ }
        }
        public static void Clear(string origin)
        {
            try { File.Delete(PathFor(origin)); }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { /* A stale file is rejected by the server. */ }
        }
    }
}
