# Runs window tests on a desktop of their own, so that they never take the mouse, the keyboard or the focus of whoever is
# using the computer. Nothing is shown; the tests' output appears here. Run after Build.ps1:
#   powershell -ExecutionPolicy Bypass -File desktop\tests\run.ps1 chat layout board [-Minutes 5]
# Not for layout -Mouse: Windows delivers real mouse input only to the visible desktop.
param([Parameter(Mandatory, Position = 0, ValueFromRemainingArguments)][string[]]$Tests, [int]$Minutes = 5)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class HiddenDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup { public int cb; public string reserved, desktop, title; public int x, y, w, h, cx, cy, fill, flags; public short show, reserved2; public IntPtr data, input, output, error; }
  [StructLayout(LayoutKind.Sequential)] struct Info { public IntPtr process, thread; public int processId, threadId; }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public long a, b; public uint flags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; public ulong i, j, k, l, m, n; public UIntPtr o, p, q, r; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string file, StringBuilder command, IntPtr a, IntPtr b, bool inherit, uint flags, IntPtr environment, string folder, ref Startup startup, out Info info);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  // Everything the test starts ends with it, also after the time limit. Returns the exit code, or -1 for the time limit.
  public static int Run(string command, int milliseconds) {
    string name = "AgentDeskTests" + System.Diagnostics.Process.GetCurrentProcess().Id;
    IntPtr desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero), job = IntPtr.Zero;
    if (desktop == IntPtr.Zero) throw new Win32Exception();
    try {
      job = CreateJobObject(IntPtr.Zero, null);
      Limits limits = new Limits(); limits.flags = 0x2000;
      if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))) throw new Win32Exception();
      Startup startup = new Startup(); startup.cb = Marshal.SizeOf(startup); startup.desktop = "WinSta0\\" + name;
      Info info;
      if (!CreateProcess(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, false, 0x08000004, IntPtr.Zero, null, ref startup, out info)) throw new Win32Exception();
      try {
        if (!AssignProcessToJobObject(job, info.process)) throw new Win32Exception();
        ResumeThread(info.thread);
        if (WaitForSingleObject(info.process, (uint)milliseconds) != 0) return -1;
        int code; GetExitCodeProcess(info.process, out code); return code;
      } finally { CloseHandle(info.thread); CloseHandle(info.process); }
    } finally { if (job != IntPtr.Zero) CloseHandle(job); CloseDesktop(desktop); }
  }
}
'@
$failed = 0
foreach ($test in $Tests) {
  $file = Join-Path $PSScriptRoot "$test.uia.ps1"; if (-not (Test-Path $file)) { $file = Join-Path $PSScriptRoot "$test.ps1" }
  if (-not (Test-Path $file)) { throw "There is no test named $test." }
  $log = Join-Path (Split-Path $PSScriptRoot) "obj\$test-hidden.log"; Remove-Item $log -ErrorAction SilentlyContinue
  $started = Get-Date
  $code = [HiddenDesktop]::Run("cmd.exe /d /c `"powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$file`" > `"$log`" 2>&1`"", $Minutes * 60000)
  Write-Output "== $test ($([int]((Get-Date) - $started).TotalSeconds) s)"
  if (Test-Path $log) { Get-Content $log }
  if ($code -ne 0) { $failed++; Write-Output $(if ($code -eq -1) { "FAIL $test took longer than $Minutes minutes" } else { "FAIL $test ended with code $code" }) }
}
if ($failed) { exit 1 }
