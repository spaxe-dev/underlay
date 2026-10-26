using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class ParentChildProbe
{
    [DllImport("user32.dll")] static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr child);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr h, int index, IntPtr value);

    static string logPath;

    static void Log(string message)
    {
        File.AppendAllText(logPath, DateTime.Now.ToString("HH:mm:ss.fff ") + message + "\r\n");
    }

    [STAThread]
    public static void Main(string[] args)
    {
        logPath = args[1];
        if (args[0] == "parent")
        {
            RunParent(args[2]);
        }
        else if (args[0] == "child")
        {
            RunChild(args[2]);
        }
    }

    static void RunParent(string hwndFile)
    {
        var form = new Form();
        var handle = form.Handle; // creates a hidden top-level window
        File.WriteAllText(hwndFile, handle.ToInt64().ToString());
        Log("parent hwnd=0x" + handle.ToInt64().ToString("X") + " visible=" + IsWindowVisible(handle));
        var timer = new System.Windows.Forms.Timer { Interval = 4000 };
        timer.Tick += (s, e) =>
        {
            timer.Stop();
            Log("parent disposing window");
            form.Dispose(); // DestroyWindow on the parent
            Log("parent disposed; waiting before process exit");
            var quit = new System.Windows.Forms.Timer { Interval = 800 };
            quit.Tick += (s2, e2) =>
            {
                quit.Stop();
                Log("parent process exiting");
                Application.ExitThread();
            };
            quit.Start();
        };
        timer.Start();
        Application.Run();
        Log("parent message loop ended");
    }

    static void RunChild(string hwndFile)
    {
        var parent = (IntPtr)long.Parse(File.ReadAllText(hwndFile));
        var form = new Form();
        var handle = form.Handle;
        const int GWL_STYLE = -16;
        const long WS_CHILD = 0x40000000;
        var style = GetWindowLongPtr(handle, GWL_STYLE).ToInt64();
        SetWindowLongPtr(handle, GWL_STYLE, (IntPtr)((style & ~0x00CF0000L) | WS_CHILD));
        var previous = SetParent(handle, parent);
        Log("child hwnd=0x" + handle.ToInt64().ToString("X") + " oldparent=0x" + previous.ToInt64().ToString("X")
            + " newparent=0x" + GetParent(handle).ToInt64().ToString("X"));
        var timer = new System.Windows.Forms.Timer { Interval = 500 };
        timer.Tick += (s, e) =>
        {
            Log("child alive=" + IsWindow(handle) + " visible=" + IsWindowVisible(handle)
                + " parent=0x" + GetParent(handle).ToInt64().ToString("X"));
        };
        timer.Start();
        var quit = new System.Windows.Forms.Timer { Interval = 8000 };
        quit.Tick += (s, e) =>
        {
            quit.Stop();
            Log("child exiting voluntarily");
            Application.ExitThread();
        };
        quit.Start();
        Application.Run();
        Log("child message loop ended");
    }
}
