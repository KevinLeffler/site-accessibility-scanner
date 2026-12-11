param([uint32]$RootPid, [int]$Seconds = 120)
# Watches one program and every program it started (the app and its browser parts):
# four times a second, is one of their windows in front, and is one of them on a screen?
# A desktop test starts this next to the test copy of the app and reads the lines after.
# Prints "LOOK front=<True|False> [frontwin=<class|title|pid|root>] onscreen=<class@left,top widthxheight / ...>".
$src = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class WinWatch {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint f, uint p);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct PE { public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr s, ref PE e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr s, ref PE e);

  // The program and everything it started, directly or not.
  static HashSet<uint> Tree(uint root) {
    var parent = new Dictionary<uint, uint>();
    IntPtr snap = CreateToolhelp32Snapshot(2, 0);
    PE e = new PE(); e.dwSize = (uint)Marshal.SizeOf(typeof(PE));
    if (Process32FirstW(snap, ref e)) do { parent[e.th32ProcessID] = e.th32ParentProcessID; } while (Process32NextW(snap, ref e));
    CloseHandle(snap);
    var tree = new HashSet<uint>();
    if (!parent.ContainsKey(root)) return tree;
    tree.Add(root);
    bool grew = true;
    while (grew) { grew = false; foreach (var kv in parent) if (!tree.Contains(kv.Key) && tree.Contains(kv.Value)) { tree.Add(kv.Key); grew = true; } }
    return tree;
  }

  public static void Run(uint root, int seconds) {
    DateTime end = DateTime.Now.AddSeconds(seconds);
    HashSet<uint> tree = Tree(root);
    int n = 0;
    while (DateTime.Now < end) {
      if (n++ % 3 == 0) tree = Tree(root);
      if (!tree.Contains(root)) break;
      uint fp; GetWindowThreadProcessId(GetForegroundWindow(), out fp);
      var on = new List<string>();
      EnumWindows((h, l) => {
        uint p; GetWindowThreadProcessId(h, out p);
        if (tree.Contains(p) && IsWindowVisible(h)) {
          RECT r; GetWindowRect(h, out r);
          int w = r.R - r.L, hh = r.B - r.T;
          // Far to the upper left is where a quiet test run puts its windows.
          if (w > 30 && hh > 30 && r.R > -10000 && r.B > -10000) { var c = new StringBuilder(80); GetClassName(h, c, 80); on.Add(c + "@" + r.L + "," + r.T + " " + w + "x" + hh); }
        }
        return true;
      }, IntPtr.Zero);
      // When a window of the tree is in front, say which one: its class, title and program number.
      string which = "";
      if (tree.Contains(fp)) { IntPtr fw = GetForegroundWindow(); var fc = new StringBuilder(80); GetClassName(fw, fc, 80); var ft = new StringBuilder(120); GetWindowText(fw, ft, 120); which = " frontwin=" + fc + "|" + ft + "|pid" + fp + "|root" + root; }
      Console.WriteLine("LOOK front=" + tree.Contains(fp) + which + " onscreen=" + string.Join(" / ", on.ToArray()));
      Thread.Sleep(250);
    }
  }
}
'@
Add-Type -TypeDefinition $src
[WinWatch]::Run($RootPid, $Seconds)
