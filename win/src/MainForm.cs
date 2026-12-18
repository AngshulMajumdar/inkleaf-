using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Inkleaf
{
    // The app window: WebView2 (the Edge engine built into Windows 11) showing the Inkleaf page from the install folder.
    public class MainForm : Form
    {
        internal WebView2 wv;
        internal string pendingNote;
        internal volatile bool bioOk;
        Bridge bridge;
        const string Host = "app.inkleaf";

        // window.InkleafNative, the same interface the Android app gives the page; calls go to Bridge synchronously.
        const string Shim = @"(() => {
  const H = () => chrome.webview.hostObjects.sync.inkleaf;
  const o = {};
  for (const k of ['start','chunk','end','http','takeResult','bioStatus','bioAuth','seal','unseal','pinNote','takeNote','penButton','platform'])
    o[k] = (...a) => H()[k](...a.map((x) => (x == null ? '' : String(x))));
  window.InkleafNative = o;
  // Windows has no system back button: Esc, Alt+Left and the mouse back button close the top note or panel
  const back = () => window.__inkleafBack && window.__inkleafBack();
  addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    const overlay = document.querySelector('.modal-back.show, .sheet-back.show');  // a dialog fading out does not count
    if ((e.key === 'Escape' && !overlay) || (e.altKey && e.key === 'ArrowLeft')) { e.preventDefault(); back(); }
  });
  addEventListener('mouseup', (e) => { if (e.button === 3) { e.preventDefault(); back(); } });
})();";

        public MainForm(string note)
        {
            pendingNote = note;
            Text = "Inkleaf";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor = Color.FromArgb(246, 247, 245);
            MinimumSize = new Size(480, 400);
            RestoreBounds_();
            wv = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
            Controls.Add(wv);
            Load += async (s, e) => await Init();
            FormClosing += (s, e) => SaveBounds();
        }

        async Task Init()
        {
            CoreWebView2Environment env;
            try
            {
                env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.DataDir, "WebView2"));
            }
            catch (WebView2RuntimeNotFoundException)
            {
                if (MessageBox.Show(this, "Inkleaf needs the Microsoft Edge WebView2 Runtime, which is part of Windows 11. Open Microsoft's download page now?",
                    "Inkleaf", MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                    Open("https://developer.microsoft.com/microsoft-edge/webview2/");
                Close();
                return;
            }
            await wv.EnsureCoreWebView2Async(env);
            var core = wv.CoreWebView2;
            var st = core.Settings;
            st.IsStatusBarEnabled = false;
            st.IsZoomControlEnabled = false;          // Inkleaf zooms the page itself
            st.IsPinchZoomEnabled = false;
            st.IsSwipeNavigationEnabled = false;      // a sideways swipe must not navigate away
            st.AreBrowserAcceleratorKeysEnabled = false;
            st.IsGeneralAutofillEnabled = false;
            st.IsPasswordAutosaveEnabled = false;
            st.AreDevToolsEnabled = Program.SelfTest != null;
            st.AreDefaultContextMenusEnabled = true;  // cut/copy/paste in text

            string www = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "www");
            core.SetVirtualHostNameToFolderMapping(Host, www, CoreWebView2HostResourceAccessKind.DenyCors);
            bridge = new Bridge(this);
            core.AddHostObjectToScript("inkleaf", bridge);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Shim);

            core.NewWindowRequested += (s, e) => { e.Handled = true; Open(e.Uri); };
            core.NavigationStarting += (s, e) =>
            {
                if (!e.Uri.StartsWith("https://" + Host + "/")) { e.Cancel = true; Open(e.Uri); }
            };
            core.PermissionRequested += (s, e) =>
            {
                // the microphone for voice notes; nothing else
                e.State = e.PermissionKind == CoreWebView2PermissionKind.Microphone ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
            };
            if (Program.SelfTest != null)
                core.NavigationCompleted += async (s, e) =>
                {
                    await Task.Delay(1500);
                    await core.ExecuteScriptAsync(File.ReadAllText(Program.SelfTest) + "\n;0");
                };
            core.Navigate("https://" + Host + "/index.html");
        }

        internal static void Open(string uri)
        {
            if (uri != null && (uri.StartsWith("https://") || uri.StartsWith("http://") || uri.StartsWith("mailto:")))
                try { Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true }); } catch { }
        }

        internal void Js(string code)
        {
            if (IsDisposed) return;
            if (InvokeRequired) { BeginInvoke(new Action(() => Js(code))); return; }
            if (wv.CoreWebView2 != null) _ = wv.CoreWebView2.ExecuteScriptAsync(code);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Program.OpenMsg)
            {
                string f = Path.Combine(Program.DataDir, "open.txt");
                try { if (File.Exists(f)) { pendingNote = File.ReadAllText(f).Trim(); File.Delete(f); } } catch { }
                if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                Activate();
                Js("window.__openPending&&__openPending()");
                return;
            }
            base.WndProc(ref m);
        }

        // ---- window size and position between runs (a tablet starts maximised)
        string BoundsFile => Path.Combine(Program.DataDir, "window.txt");

        void RestoreBounds_()
        {
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1200, 820);
            WindowState = FormWindowState.Maximized;
            try
            {
                var p = File.ReadAllText(BoundsFile).Split(',');
                var r = new Rectangle(int.Parse(p[0]), int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]));
                if (Screen.FromRectangle(r).WorkingArea.IntersectsWith(r) && r.Width >= 480 && r.Height >= 400)
                {
                    StartPosition = FormStartPosition.Manual;
                    Bounds = r;
                    WindowState = p[4] == "1" ? FormWindowState.Maximized : FormWindowState.Normal;
                }
            }
            catch { }
        }

        void SaveBounds()
        {
            try
            {
                var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                File.WriteAllText(BoundsFile, $"{r.X},{r.Y},{r.Width},{r.Height},{(WindowState == FormWindowState.Maximized ? 1 : 0)}");
            }
            catch { }
        }
    }
}
