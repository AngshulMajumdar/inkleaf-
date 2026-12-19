using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using Windows.Security.Credentials.UI;

namespace Inkleaf
{
    // window.InkleafNative on Windows. Same methods and answers as the Android app's bridge, so the page code is shared.
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public class Bridge
    {
        readonly MainForm form;
        readonly ConcurrentDictionary<string, string> results = new ConcurrentDictionary<string, string>();
        static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(120) };
        FileStream file;
        string filePath;
        volatile string bio = "no";

        public Bridge(MainForm f)
        {
            form = f;
            Task.Run(async () =>
            {
                try { bio = await UserConsentVerifier.CheckAvailabilityAsync() == UserConsentVerifierAvailability.Available ? "yes" : "no"; }
                catch { bio = "no"; }
            });
        }

        public string platform() => "windows";
        public string penButton() => "0";   // Windows Ink already reports the barrel button and eraser to the page

        // ---------- files: start(name, mime) -> chunk(b64)... -> end("save" | "share" | "view"), into Downloads\Inkleaf
        // Windows refuses some names outright: device names (CON, NUL, COM1…, even with an extension), trailing dots
        // or spaces, and control characters.
        static string SafeFile(string name, string fallback)
        {
            name = name ?? "";
            foreach (char c in Path.GetInvalidFileNameChars()) name = name.Replace(c, ' ');
            name = name.Trim().TrimEnd('.', ' ').TrimStart('.', ' ');
            if (name.Length == 0) name = fallback;
            string stem = name.Split('.')[0].Trim();
            if (System.Text.RegularExpressions.Regex.IsMatch(stem, "^(con|prn|aux|nul|com[0-9]|lpt[0-9])$", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) name = "_" + name;
            return name;
        }

        public string start(string name, string type)
        {
            try
            {
                string dir = Path.Combine(Downloads(), "Inkleaf");
                Directory.CreateDirectory(dir);
                name = SafeFile(name, "Inkleaf file");
                string stem = Path.GetFileNameWithoutExtension(name), ext = Path.GetExtension(name), p = Path.Combine(dir, name);
                for (int i = 2; File.Exists(p); i++) p = Path.Combine(dir, $"{stem} ({i}){ext}");
                filePath = p;
                file = new FileStream(p, FileMode.CreateNew, FileAccess.Write);
                return "ok";
            }
            catch (Exception e) { return "error: " + e.Message; }
        }

        public string chunk(string b64)
        {
            try { var b = Convert.FromBase64String(b64); file.Write(b, 0, b.Length); return "ok"; }
            catch (Exception e) { return "error: " + e.Message; }
        }

        public string end(string mode)
        {
            try
            {
                file.Dispose(); file = null;
                string path = filePath;
                // launched from another thread: the page is waiting on this call and must not wait for the other app
                if (mode == "share") Sta(() => Process.Start("explorer.exe", "/select,\"" + path + "\""));
                else if (mode == "view")
                    Sta(() =>
                    {
                        try { Process.Start(new ProcessStartInfo(path) { UseShellExecute = true }); }
                        catch { Process.Start("rundll32.exe", "shell32.dll,OpenAs_RunDLL " + path); }
                    });
                return "ok";
            }
            catch (Exception e) { return "error: " + e.Message; }
        }

        // ---------- HTTP outside the page (WebDAV sync, Claude API); result fetched with takeResult(id) after __nativeDone(id)
        public string http(string id, string method, string url, string headers, string body)
        {
            Task.Run(async () =>
            {
                string r;
                try
                {
                    var req = new HttpRequestMessage(new HttpMethod(method), url);
                    if (body.Length > 0) req.Content = new ByteArrayContent(Convert.FromBase64String(body));
                    foreach (var kv in ParseHeaders(headers))
                    {
                        if (kv.Key.StartsWith("content-", StringComparison.OrdinalIgnoreCase))
                        {
                            if (req.Content == null) req.Content = new ByteArrayContent(new byte[0]);
                            req.Content.Headers.Remove(kv.Key);
                            req.Content.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
                        }
                        else req.Headers.TryAddWithoutValidation(kv.Key, kv.Value);
                    }
                    using (var res = await Http.SendAsync(req))
                    {
                        var bytes = await res.Content.ReadAsByteArrayAsync();
                        r = "{\"status\":" + (int)res.StatusCode + ",\"body\":\"" + Convert.ToBase64String(bytes) + "\"}";
                    }
                }
                catch (Exception e) { r = "{\"status\":0,\"error\":" + Json(e.GetBaseException().Message) + "}"; }
                results[id] = r;
                form.Js("window.__nativeDone&&__nativeDone(" + int.Parse(id) + ")");
            });
            return "ok";
        }

        public string takeResult(string id) => results.TryRemove(id, out var r) ? r : null;

        // ---------- Windows Hello, and the PIN kept encrypted by Windows for the signed-in user
        public string bioStatus() => bio;

        public string bioAuth(string id, string title)
        {
            form.bioOk = false;
            int n = int.Parse(id);
            form.BeginInvoke(new Action(async () =>
            {
                string status = "fail";
                try
                {
                    var r = await UserConsentVerifier.RequestVerificationAsync(title);
                    if (r == UserConsentVerificationResult.Verified) { form.bioOk = true; status = "ok"; }
                    else if (r == UserConsentVerificationResult.Canceled) status = "cancel";
                }
                catch { }
                form.Js("window.__nativeCb&&__nativeCb(" + n + ",'" + status + "')");
            }));
            return "ok";
        }

        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("inkleaf-pin");

        public string seal(string plain)
        {
            try { return Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(plain), Entropy, DataProtectionScope.CurrentUser)); }
            catch (Exception e) { return "error: " + e.Message; }
        }

        // only straight after a successful Windows Hello check, and only once
        public string unseal(string sealedText)
        {
            if (!form.bioOk) return "denied";
            form.bioOk = false;
            try { return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(sealedText), Entropy, DataProtectionScope.CurrentUser)); }
            catch (Exception e) { return "error: " + e.Message; }
        }

        // ---------- a Start menu and desktop shortcut that opens one note
        public string pinNote(string id, string title, string png)
        {
            try
            {
                if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[A-Za-z0-9_-]{1,64}$")) return "error: bad id";
                title = SafeFile(title, "Note");
                if (title.Length > 80) title = title.Substring(0, 80).TrimEnd(' ', '.');
                string iconDir = Path.Combine(Program.DataDir, "icons");
                Directory.CreateDirectory(iconDir);
                string ico = Path.Combine(iconDir, id + ".ico");
                File.WriteAllBytes(ico, PngIco(Convert.FromBase64String(png)));
                string start = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Inkleaf notes");
                Directory.CreateDirectory(start);
                foreach (var dir in new[] { start, Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory) })
                {
                    dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                    dynamic lnk = shell.CreateShortcut(Path.Combine(dir, title + ".lnk"));
                    lnk.TargetPath = System.Windows.Forms.Application.ExecutablePath;
                    lnk.Arguments = "--note " + id;
                    lnk.IconLocation = ico + ",0";
                    lnk.Description = "Open " + title + " in Inkleaf";
                    lnk.WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory;
                    lnk.Save();
                }
                return "created";
            }
            catch (Exception e) { return "error: " + e.Message; }
        }

        public string takeNote() { var n = form.pendingNote; form.pendingNote = null; return n; }

        // ---------- helpers
        static void Sta(Action a)
        {
            var t = new System.Threading.Thread(() => { try { a(); } catch { } }) { IsBackground = true };
            t.SetApartmentState(System.Threading.ApartmentState.STA);
            t.Start();
        }

        static byte[] PngIco(byte[] png)
        {
            // an .ico holding one PNG image (Windows Vista and later read these)
            int w = png[16] << 24 | png[17] << 16 | png[18] << 8 | png[19], h = png[20] << 24 | png[21] << 16 | png[22] << 8 | png[23];
            var ms = new MemoryStream();
            var b = new BinaryWriter(ms);
            b.Write((short)0); b.Write((short)1); b.Write((short)1);
            b.Write((byte)(w >= 256 ? 0 : w)); b.Write((byte)(h >= 256 ? 0 : h)); b.Write((byte)0); b.Write((byte)0);
            b.Write((short)1); b.Write((short)32); b.Write(png.Length); b.Write(22);
            b.Write(png);
            return ms.ToArray();
        }

        static string Downloads()
        {
            try
            {
                if (SHGetKnownFolderPath(new Guid("374DE290-123F-4565-9164-39C4925E467B"), 0, IntPtr.Zero, out IntPtr p) == 0)
                {
                    string s = Marshal.PtrToStringUni(p); Marshal.FreeCoTaskMem(p); return s;
                }
            }
            catch { }
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
        }

        [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid id, uint flags, IntPtr token, out IntPtr path);

        static System.Collections.Generic.IEnumerable<System.Collections.Generic.KeyValuePair<string, string>> ParseHeaders(string json)
        {
            // flat {"name":"value",...} object of strings, as native.js sends it
            var list = new System.Collections.Generic.List<System.Collections.Generic.KeyValuePair<string, string>>();
            int i = 0;
            string Str()
            {
                var sb = new StringBuilder();
                i++;
                while (json[i] != '"')
                {
                    if (json[i] == '\\')
                    {
                        i++;
                        char c = json[i];
                        if (c == 'u') { sb.Append((char)Convert.ToInt32(json.Substring(i + 1, 4), 16)); i += 4; }
                        else sb.Append(c == 'n' ? '\n' : c == 't' ? '\t' : c == 'r' ? '\r' : c == 'b' ? '\b' : c == 'f' ? '\f' : c);
                    }
                    else sb.Append(json[i]);
                    i++;
                }
                i++;
                return sb.ToString();
            }
            while (i < json.Length)
            {
                if (json[i] == '"')
                {
                    string k = Str();
                    while (json[i] != '"') i++;
                    list.Add(new System.Collections.Generic.KeyValuePair<string, string>(k, Str()));
                }
                else i++;
            }
            return list;
        }

        static string Json(string s)
        {
            var sb = new StringBuilder("\"");
            foreach (char c in s ?? "")
                sb.Append(c == '"' ? "\\\"" : c == '\\' ? "\\\\" : c < ' ' ? "\\u" + ((int)c).ToString("x4") : c.ToString());
            return sb.Append('"').ToString();
        }
    }
}
