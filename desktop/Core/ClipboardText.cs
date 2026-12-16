using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace AgentDesk.Core
{
    // Copies text with the Win32 clipboard functions. WPF's Clipboard goes through OLE, which on some computers reports
    // CLIPBRD_E_CANT_OPEN every time (clipboard monitors react to each change) even when the text has arrived.
    public static class ClipboardText
    {
        const uint UnicodeText = 13, Movable = 2;

        public static bool Set(IntPtr window, string text)
        {
            for (var attempt = 0; attempt < 20; attempt++)
            {
                if (OpenClipboard(window))
                {
                    try { return EmptyClipboard() && Put(text); }
                    finally { CloseClipboard(); }
                }
                Thread.Sleep(25);
            }
            return false;
        }
        static bool Put(string text)
        {
            var bytes = (text.Length + 1) * 2;
            var memory = GlobalAlloc(Movable, (UIntPtr)(uint)bytes);
            if (memory == IntPtr.Zero) return false;
            var target = GlobalLock(memory);
            if (target == IntPtr.Zero) { GlobalFree(memory); return false; }
            Marshal.Copy((text + "\0").ToCharArray(), 0, target, text.Length + 1);
            GlobalUnlock(memory);
            // On success Windows owns the memory.
            if (SetClipboardData(UnicodeText, memory) != IntPtr.Zero) return true;
            GlobalFree(memory);
            return false;
        }

        [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr window);
        [DllImport("user32.dll")] static extern bool EmptyClipboard();
        [DllImport("user32.dll")] static extern bool CloseClipboard();
        [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format, IntPtr memory);
        [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
        [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr memory);
        [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr memory);
        [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr memory);
    }
}
