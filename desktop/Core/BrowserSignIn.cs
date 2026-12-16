using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace AgentDesk.Core
{
    // Signs in through the browser's existing chufa.wang session. The page asks the user, then returns to a port that
    // only this program listens on, on this computer (RFC 8252). The state and the PKCE verifier never leave the
    // program, so a link sent by someone else cannot complete a sign-in here, and a code seen elsewhere is useless.
    public sealed class BrowserSignIn
    {
        static string Random()
        {
            var bytes = new byte[32];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(bytes);
            return Base64Url(bytes);
        }
        static string Base64Url(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

        readonly string state = Random();
        public string Verifier { get; } = Random();
        string Challenge { get { using var sha = SHA256.Create(); return Base64Url(sha.ComputeHash(Encoding.ASCII.GetBytes(Verifier))); } }

        // Returns the one-time code, or "" when the user pressed cancel on the page.
        public async Task<string> Run(string baseUrl, Action<string> open, CancellationToken cancel)
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            using var stop = cancel.Register(listener.Stop);
            try
            {
                var port = ((IPEndPoint)listener.LocalEndpoint).Port;
                open($"{baseUrl}/?app-login={port}.{state}.{Challenge}&app-name={Uri.EscapeDataString(Environment.MachineName)}");
                while (true)
                {
                    TcpClient client;
                    try { client = await listener.AcceptTcpClientAsync(); }
                    catch (Exception error) when (cancel.IsCancellationRequested && (error is ObjectDisposedException || error is SocketException || error is InvalidOperationException)) { throw new OperationCanceledException(cancel); }
                    using (client)
                    {
                        var answer = await Answer(client, port);
                        if (answer != null) return answer;
                    }
                }
            }
            finally { listener.Stop(); }
        }

        // Anything but the expected return is refused and the wait continues.
        async Task<string> Answer(TcpClient client, int port)
        {
            try
            {
                var stream = client.GetStream();
                var buffer = new byte[8192];
                var length = 0;
                while (length < buffer.Length)
                {
                    var read = stream.ReadAsync(buffer, length, buffer.Length - length);
                    if (await Task.WhenAny(read, Task.Delay(3000)) != read) return null;
                    if (read.Result == 0) break;
                    length += read.Result;
                    if (Encoding.ASCII.GetString(buffer, 0, length).Contains("\r\n\r\n")) break;
                }
                var lines = Encoding.ASCII.GetString(buffer, 0, length).Split(new[] { "\r\n" }, StringSplitOptions.None);
                var first = lines[0].Split(' ');
                var host = lines.FirstOrDefault(line => line.StartsWith("Host:", StringComparison.OrdinalIgnoreCase))?.Substring(5).Trim();
                var query = new Dictionary<string, string>();
                if (first.Length > 1 && first[0] == "GET" && host == "127.0.0.1:" + port && first[1].StartsWith("/signed-in?", StringComparison.Ordinal))
                    foreach (var part in first[1].Substring("/signed-in?".Length).Split('&')) { var pair = part.Split(new[] { '=' }, 2); query[pair[0]] = pair.Length > 1 ? Uri.UnescapeDataString(pair[1]) : ""; }
                var expected = query.TryGetValue("state", out var returned) && returned == state;
                query.TryGetValue("code", out var code);
                var done = expected && !string.IsNullOrEmpty(code);
                var text = !expected ? "" : I18n.T(done ? "已登录，可以回到 Agent 协调台了。" : "已取消登录。");
                var body = Encoding.UTF8.GetBytes(expected ? "<!doctype html><meta charset=\"utf-8\"><title>Agent 协调台</title><style>body{display:grid;place-items:center;height:90vh;font:18px system-ui,sans-serif;color-scheme:light dark}</style><p>" + WebUtility.HtmlEncode(text) + "</p>" : "Not found");
                var head = Encoding.ASCII.GetBytes($"HTTP/1.1 {(expected ? "200 OK" : "404 Not Found")}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {body.Length}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\n\r\n");
                await stream.WriteAsync(head, 0, head.Length);
                await stream.WriteAsync(body, 0, body.Length);
                return expected ? code ?? "" : null;
            }
            catch (Exception error) when (error is IOException || error is SocketException || error is AggregateException || error is UriFormatException) { return null; }
        }
    }
}
