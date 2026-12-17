using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using AgentDesk.Core;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace AgentDesk.Controls
{
    // Shows one page written by an agent with the Edge WebView2 that is part of Windows. The page runs no scripts, loads
    // nothing and leads nowhere by itself; a link the user clicks opens in the browser. The web view is a window of its own
    // that covers everything WPF draws at its place, so it must be hidden below dialogs.
    public sealed class WebPage : Border
    {
        const string Address = "https://page.agentdesk.invalid/";
        const string Policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
        static Task<CoreWebView2Environment> environment;
        WebView2 view;
        byte[] content = new byte[0];
        public event Action Failed;
        // The wheel was turned further at the end of the page.
        public event Action<double> Beyond;
        public WebView2 View => view;

        static Task<CoreWebView2Environment> Open()
        {
            if (environment != null && !environment.IsFaulted) return environment;
            var folder = Path.Combine(!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AGENTDESK_DATA")) ? Settings.Folder : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AgentDesk"), "WebView2");
            var loader = Path.Combine(folder, "loader-" + typeof(CoreWebView2Environment).Assembly.GetName().Version);
            Libraries.Unpack("WebView2Loader.dll", loader);
            CoreWebView2Environment.SetLoaderDllFolderPath(loader);
            return environment = CoreWebView2Environment.CreateAsync(null, folder);
        }
        public static bool Unavailable(Exception error) => error is WebView2RuntimeNotFoundException || error is COMException || error is IOException || error is UnauthorizedAccessException || error is DllNotFoundException || error is BadImageFormatException || error is InvalidOperationException || error is ArgumentException || error is TaskCanceledException;

        public async Task Show(byte[] html, System.Drawing.Color background)
        {
            content = html;
            if (view == null)
            {
                var fresh = view = new WebView2 { DefaultBackgroundColor = background };
                Child = fresh;
                var host = await Open();
                if (view != fresh) return;
                var options = host.CreateCoreWebView2ControllerOptions();
                options.IsInPrivateModeEnabled = true;
                await fresh.EnsureCoreWebView2Async(host, options);
                if (view != fresh) return;
                Prepare(fresh.CoreWebView2, host);
            }
            else if (view.CoreWebView2 == null) return; // Still starting; it shows the latest content.
            view.DefaultBackgroundColor = background;
            view.CoreWebView2.Navigate(Address + "?" + Guid.NewGuid().ToString("N"));
        }
        void Prepare(CoreWebView2 core, CoreWebView2Environment host)
        {
            var settings = core.Settings;
            // The policy sent with the page keeps every script of its own from running; only the line about the wheel below does.
            settings.AreHostObjectsAllowed = settings.AreDevToolsEnabled = settings.AreDefaultContextMenusEnabled = settings.AreBrowserAcceleratorKeysEnabled = settings.AreDefaultScriptDialogsEnabled = settings.IsGeneralAutofillEnabled = settings.IsPasswordAutosaveEnabled = false;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (s, e) =>
            {
                var own = e.Request.Uri.StartsWith(Address + "?", StringComparison.Ordinal) && e.ResourceContext == CoreWebView2WebResourceContext.Document;
                e.Response = own ? host.CreateWebResourceResponse(new MemoryStream(content), 200, "OK", "Content-Type: text/html; charset=utf-8\r\nContent-Security-Policy: " + Policy + "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer")
                    : host.CreateWebResourceResponse(null, 403, "Blocked", "");
            };
            core.NavigationStarting += (s, e) => { if (!e.Uri.StartsWith(Address + "?", StringComparison.Ordinal)) { e.Cancel = true; if (e.IsUserInitiated) Follow(e.Uri); } };
            core.NewWindowRequested += (s, e) => { e.Handled = true; if (e.IsUserInitiated) Follow(e.Uri); };
            core.DownloadStarting += (s, e) => e.Cancel = true;
            core.PermissionRequested += (s, e) => e.State = CoreWebView2PermissionState.Deny;
            core.ProcessFailed += (s, e) => Dispatcher.BeginInvoke(new Action(() => { Close(); Failed?.Invoke(); }));
            core.WebMessageReceived += (s, e) => { if (double.TryParse(e.TryGetWebMessageAsString(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var delta)) Beyond?.Invoke(Math.Max(-2000, Math.Min(2000, delta))); };
            core.NavigationCompleted += async (s, e) =>
            {
                // Also after a link that was refused, when the page is still the same.
                try { await core.ExecuteScriptAsync("window.wheelSent||(window.wheelSent=1,addEventListener('wheel',e=>{const p=document.scrollingElement;if(!e.ctrlKey&&(e.deltaY<0?p.scrollTop<=0:p.scrollTop+innerHeight>=p.scrollHeight-1))chrome.webview.postMessage(String(e.deltaY))},{passive:true}))"); }
                catch (Exception error) when (Unavailable(error)) { /* Closed meanwhile. */ }
            };
        }
        static void Follow(string address) { if (Uri.TryCreate(address, UriKind.Absolute, out var uri) && (uri.Scheme == "https" || uri.Scheme == "http")) MainWindow.OpenBrowser(uri.AbsoluteUri); }
        // Ends the browser processes too; the next page starts them again.
        public void Close()
        {
            var old = view;
            view = null;
            Child = null;
            old?.Dispose();
        }
    }
}
