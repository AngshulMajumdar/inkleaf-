using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace Inkleaf
{
    static class Program
    {
        // Message a second copy of Inkleaf sends to the running one ("open this note"); the note id is in open.txt.
        internal static readonly int OpenMsg = RegisterWindowMessage("InkleafOpenNote");
        internal static string DataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Inkleaf");
        internal static string SelfTest;   // path of a test script to run inside the page (functional tests only)

        [STAThread]
        static void Main(string[] args)
        {
            string note = null;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--note" && i + 1 < args.Length) note = args[++i];
                else if (args[i] == "--data" && i + 1 < args.Length) DataDir = args[++i];
                else if (args[i] == "--selftest" && i + 1 < args.Length) SelfTest = args[++i];
            }
            Directory.CreateDirectory(DataDir);

            bool first;
            using (var mutex = new Mutex(true, "Local\\InkleafNotes-" + DataDir.GetHashCode().ToString("x"), out first))
            {
                if (!first)
                {
                    // already running: hand the note over and bring that window forward
                    if (note != null) File.WriteAllText(Path.Combine(DataDir, "open.txt"), note);
                    AllowSetForegroundWindow(-1);
                    PostMessage((IntPtr)0xffff, OpenMsg, IntPtr.Zero, IntPtr.Zero);
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(note));
            }
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int RegisterWindowMessage(string name);
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hWnd, int msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
    }
}
