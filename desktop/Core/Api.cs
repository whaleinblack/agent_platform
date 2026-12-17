using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace AgentDesk.Core
{
    public sealed class ApiError : Exception
    {
        public ApiError(string source, int status, string code = "", bool signInRequired = false) : base(source)
        {
            Source = source;
            Status = status;
            Code = code ?? "";
            SignInRequired = signInRequired;
        }
        public new string Source { get; }
        public int Status { get; }
        public string Code { get; }
        public bool SignInRequired { get; }
        public bool Stale { get; set; }
    }

    // HTTP client for the online platform and the central account service, with the same error handling as the
    // web client's api(). Signing in works like the account page: identifier and password go over HTTPS to
    // /account/api/login and the server answers with the chufa_session cookie; writes then carry the session's
    // CSRF token. Signing in through the browser gives this program its own credential (app_…) instead of a cookie.
    // The password is never stored; only the cookie or the credential is kept (see SessionStore).
    public sealed class Api
    {
        const string CookieName = "chufa_session";
        readonly HttpClient http;
        readonly CookieContainer cookies = new CookieContainer();
        readonly Uri baseUri;
        readonly bool persistSession;
        string storedCookie = "";
        string appToken = "";

        public Api(string baseUrl, string devCookie)
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12 | (SecurityProtocolType)12288;
            baseUri = new Uri(baseUrl.TrimEnd('/') + "/");
            persistSession = string.IsNullOrEmpty(devCookie);
            http = new HttpClient(new HttpClientHandler { CookieContainer = cookies, UseCookies = true, AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(12) };
            storedCookie = persistSession ? SessionStore.Load(Origin) : "";
            var initial = persistSession ? storedCookie : devCookie;
            if (initial.StartsWith("app_", StringComparison.Ordinal)) appToken = initial;
            else if (initial != "")
            {
                try { cookies.Add(new Cookie(CookieName, initial, "/", baseUri.Host) { Secure = baseUri.Scheme == "https", HttpOnly = true }); }
                catch (CookieException) { SessionStore.Clear(Origin); storedCookie = ""; }
            }
        }
        public string BaseUrl => baseUri.ToString().TrimEnd('/');
        public string Origin => baseUri.GetLeftPart(UriPartial.Authority);
        public string Token { get; set; } = "";
        public int Generation { get; set; }
        // Counts successful sign-ins, so that a slow sign-out does not end a newer one.
        public int SignIns { get; private set; }
        public event EventHandler SignInRequired;

        // A password only ever goes over HTTPS (or to a local development server).
        public bool CanSendPassword => baseUri.Scheme == "https" || baseUri.IsLoopback;

        Cookie SessionCookie => cookies.GetCookies(baseUri).Cast<Cookie>().FirstOrDefault(cookie => cookie.Name == CookieName && !cookie.Expired);

        // Keeps a new or rotated session across restarts.
        public void PersistSession()
        {
            var value = SessionCookie?.Value ?? "";
            if (!persistSession || value == "" || value == storedCookie) return;
            SessionStore.Save(Origin, value);
            storedCookie = value;
        }

        // Forgets this computer's session (the server side is revoked separately by Logout).
        public void ForgetSession()
        {
            foreach (var cookie in cookies.GetCookies(baseUri).Cast<Cookie>().Where(cookie => cookie.Name == CookieName)) cookie.Expired = true;
            if (persistSession) SessionStore.Clear(Origin);
            storedCookie = appToken = "";
            Token = "";
        }

        async Task<(int status, object data)> Exchange(string url, string method, object body, CancellationToken cancel = default)
        {
            using var request = new HttpRequestMessage(new HttpMethod(method), url);
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            request.Headers.CacheControl = new CacheControlHeaderValue { NoStore = true };
            request.Headers.TryAddWithoutValidation("Origin", Origin);
            var credential = string.IsNullOrEmpty(Token) ? appToken : Token;
            if (!string.IsNullOrEmpty(credential) && url.StartsWith(BaseUrl + "/", StringComparison.Ordinal)) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
            if (body != null) request.Content = new StringContent(Json.Write(body), Encoding.UTF8, "application/json");
            HttpResponseMessage response;
            try { response = await http.SendAsync(request, cancel).ConfigureAwait(true); }
            catch (TaskCanceledException) { throw new ApiError("请求超时，请检查本地服务。", 0); }
            catch (HttpRequestException) { throw new ApiError("无法连接本地服务，请检查服务是否已启动。", 0); }
            using (response)
            {
                var text = await response.Content.ReadAsStringAsync().ConfigureAwait(true);
                object data;
                // A large project takes a moment to read; the window stays usable meanwhile.
                try { data = await Task.Run(() => Json.Parse(text)); } catch { data = null; }
                return ((int)response.StatusCode, data);
            }
        }

        public async Task<Dictionary<string, object>> Send(string path, string method = "GET", object body = null, CancellationToken cancel = default)
        {
            var generation = Generation;
            var (status, data) = await Exchange(path.StartsWith("/api/", StringComparison.Ordinal) ? BaseUrl + path : path, method, body, cancel);
            // Sign-in state changed while this request was in flight: drop it.
            if (generation != Generation) throw new ApiError("登录状态已变化，请重试。", 0) { Stale = true };
            if (status < 200 || status >= 300)
            {
                if (status == 401 || J.Bool(data, "ownerSignInRequired"))
                {
                    SignInRequired?.Invoke(this, EventArgs.Empty);
                    throw new ApiError("需要管理员登录", status, "", true);
                }
                var detail = J.Get(data, "error") is string error ? error : J.Str(J.Get(data, "error"), "message") is var nested && nested != "" ? nested : J.Str(data, "message");
                throw new ApiError(detail != "" ? detail : I18n.T("请求失败（{status}）", "status", status), status, J.Str(data, "code"));
            }
            if (!(data is Dictionary<string, object> result)) throw new ApiError("服务器返回了无效的数据。", status);
            return result;
        }

        // Files travel as bytes in small parts; a part that gets no answer is repeated. Returns the ID for the message.
        public async Task<string> Upload(string projectId, string name, byte[] content, Action<double> progress, Func<bool> cancelled)
        {
            var begun = await Send("/api/uploads", "POST", new Dictionary<string, object> { ["projectId"] = projectId, ["name"] = name, ["size"] = content.Length });
            var id = J.Str(begun, "id");
            var chunk = Math.Max(1024, (int)(J.Num(begun, "chunk") ?? 65536));
            for (var offset = 0; offset < content.Length; offset += chunk)
            {
                if (cancelled()) { try { await Send("/api/uploads/" + id + "/remove", "POST", new Dictionary<string, object>()); } catch (ApiError) { } return ""; }
                var length = Math.Min(chunk, content.Length - offset);
                for (var attempt = 0; ; attempt++)
                {
                    var (status, data) = await Raw(HttpMethod.Put, BaseUrl + "/api/uploads/" + id + "?offset=" + offset, new ByteArrayContent(content, offset, length));
                    if (status >= 200 && status < 300) break;
                    if (status != 0 && status < 500 || attempt >= 3) throw new ApiError(status == 0 ? "无法连接本地服务，请检查服务是否已启动。" : J.Str(Parse(data), "error"), status, J.Str(Parse(data), "code"));
                    await Task.Delay(600 << attempt);
                }
                progress((offset + length) / (double)content.Length);
            }
            return id;
        }
        public Task<byte[]> Download(string id) => Read("/api/files/" + Uri.EscapeDataString(id));
        // Content that is not JSON: files and the rendered roadmap.
        public async Task<byte[]> Read(string path)
        {
            var (status, data) = await Raw(HttpMethod.Get, BaseUrl + path, null);
            if (status < 200 || status >= 300) throw new ApiError(status == 0 ? "无法连接本地服务，请检查服务是否已启动。" : J.Str(Parse(data), "error"), status, J.Str(Parse(data), "code"));
            return data;
        }
        static object Parse(byte[] data) { try { return Json.Parse(Encoding.UTF8.GetString(data)); } catch { return null; } }
        async Task<(int status, byte[] data)> Raw(HttpMethod method, string url, HttpContent content)
        {
            using var request = new HttpRequestMessage(method, url) { Content = content };
            request.Headers.TryAddWithoutValidation("Origin", Origin);
            var credential = string.IsNullOrEmpty(Token) ? appToken : Token;
            if (!string.IsNullOrEmpty(credential)) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
            if (content != null) content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            try
            {
                using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(true);
                return ((int)response.StatusCode, await response.Content.ReadAsByteArrayAsync().ConfigureAwait(true));
            }
            catch (Exception error) when (error is HttpRequestException || error is TaskCanceledException || error is System.IO.IOException) { return (0, new byte[0]); }
        }

        // Central sign-in, the same request as the account page. Errors carry the service's code.
        public async Task Login(string identifier, string password)
        {
            if (!CanSendPassword) throw new ApiError("登录地址不是 HTTPS，已阻止发送密码。", 0);
            var (status, data) = await Exchange(Origin + "/account/api/login", "POST", new Dictionary<string, object> { ["identifier"] = identifier, ["password"] = password });
            if (status < 200 || status >= 300) throw new ApiError("暂时无法完成操作，请重试。", status, J.Str(data, "code"));
            if (SessionCookie == null) throw new ApiError("服务器返回了无效的数据。", status);
            // Answers to requests from before the sign-in say "signed out" and must not undo it.
            Generation++;
            SignIns++;
            PersistSession();
        }

        // Sign-in through the browser: exchanges the one-time code for this program's own credential.
        public async Task LoginWithCode(string code, string verifier)
        {
            var (status, data) = await Exchange(BaseUrl + "/api/app-sessions/token", "POST", new Dictionary<string, object> { ["code"] = code, ["verifier"] = verifier });
            var token = J.Str(data, "token");
            if (status < 200 || status >= 300 || !token.StartsWith("app_", StringComparison.Ordinal)) throw new ApiError("暂时无法完成操作，请重试。", status, J.Str(data, "code"));
            ForgetSession();
            Generation++;
            SignIns++;
            appToken = token;
            if (persistSession) SessionStore.Save(Origin, token);
        }

        // Revokes this program's own sign-in, or the cookie session centrally (all services), then forgets it here even if the server can't be reached.
        public async Task Logout()
        {
            var before = SignIns;
            try { await Exchange(appToken != "" ? BaseUrl + "/api/app-sessions/current/revoke" : Origin + "/account/api/logout", "POST", new Dictionary<string, object>()); }
            finally { if (before == SignIns) ForgetSession(); }
        }
    }
}
