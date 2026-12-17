using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace AgentDesk.Core
{
    // 16 kHz mono sound from the default microphone in pieces of a tenth of a second, through the Windows wave interface.
    sealed class Microphone : IDisposable
    {
        public const int Rate = 16000;
        const int Pieces = 10, PieceBytes = Rate / 10 * 2;
        [StructLayout(LayoutKind.Sequential, Pack = 2)] struct Format { public short Tag, Channels; public int Rate, BytesPerSecond; public short Align, Bits, Extra; }
        [StructLayout(LayoutKind.Sequential)] struct Header { public IntPtr Data; public int Length, Recorded; public IntPtr User; public int Flags, Loops; public IntPtr Next, Reserved; }
        [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr device, int id, ref Format format, IntPtr callback, IntPtr instance, int flags);
        [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr device, IntPtr header, int size);
        [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr device, IntPtr header, int size);
        [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr device, IntPtr header, int size);
        [DllImport("winmm.dll")] static extern int waveInStart(IntPtr device);
        [DllImport("winmm.dll")] static extern int waveInReset(IntPtr device);
        [DllImport("winmm.dll")] static extern int waveInClose(IntPtr device);

        readonly Action<float[]> heard;
        readonly Action lost;
        readonly AutoResetEvent filled = new AutoResetEvent(false);
        readonly Thread thread;
        readonly IntPtr device, memory;
        readonly int headerSize = Marshal.SizeOf(typeof(Header));
        volatile bool stopping;

        // Checks may play a sound file instead (needs AGENTDESK_DATA).
        static string TestFile => !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AGENTDESK_DATA")) ? Environment.GetEnvironmentVariable("AGENTDESK_SPEECH_WAV") : null;

        public Microphone(Action<float[]> heard, Action lost)
        {
            this.heard = heard;
            this.lost = lost;
            if (!string.IsNullOrEmpty(TestFile)) thread = new Thread(Play);
            else
            {
                var format = new Format { Tag = 1, Channels = 1, Rate = Rate, BytesPerSecond = Rate * 2, Align = 2, Bits = 16 };
                if (waveInOpen(out device, -1, ref format, filled.SafeWaitHandle.DangerousGetHandle(), IntPtr.Zero, 0x50000) != 0)
                    throw new IOException(I18n.T("没有可用的麦克风。请检查是否已连接，以及 Windows 设置的“隐私和安全性 → 麦克风”是否允许桌面应用使用。"));
                memory = Marshal.AllocHGlobal(Pieces * (headerSize + PieceBytes));
                for (var i = 0; i < Pieces; i++)
                {
                    Marshal.StructureToPtr(new Header { Data = memory + Pieces * headerSize + i * PieceBytes, Length = PieceBytes }, HeaderAt(i), false);
                    waveInPrepareHeader(device, HeaderAt(i), headerSize);
                    waveInAddBuffer(device, HeaderAt(i), headerSize);
                }
                waveInStart(device);
                thread = new Thread(Record);
            }
            thread.IsBackground = true;
            thread.Start();
        }
        IntPtr HeaderAt(int i) => memory + i * headerSize;

        void Record()
        {
            for (var next = 0; !stopping;)
            {
                // An unplugged microphone simply stops delivering.
                if (!filled.WaitOne(3000)) { if (!stopping) lost(); return; }
                for (; !stopping; next = (next + 1) % Pieces)
                {
                    var header = (Header)Marshal.PtrToStructure(HeaderAt(next), typeof(Header));
                    if ((header.Flags & 1) == 0) break;
                    var bytes = new byte[header.Recorded];
                    Marshal.Copy(header.Data, bytes, 0, bytes.Length);
                    if (waveInAddBuffer(device, HeaderAt(next), headerSize) != 0) { lost(); return; }
                    heard(Samples(bytes, 0, bytes.Length));
                }
            }
        }
        static float[] Samples(byte[] bytes, int from, int length)
        {
            var samples = new float[length / 2];
            for (var i = 0; i < samples.Length; i++) samples[i] = BitConverter.ToInt16(bytes, from + i * 2) / 32768f;
            return samples;
        }
        void Play()
        {
            var bytes = File.ReadAllBytes(TestFile);
            var at = 12;
            while (Encoding.ASCII.GetString(bytes, at, 4) != "data") at += 8 + BitConverter.ToInt32(bytes, at + 4);
            for (at += 8; !stopping; at += PieceBytes)
            {
                heard(at + PieceBytes <= bytes.Length ? Samples(bytes, at, PieceBytes) : new float[PieceBytes / 2]);
                Thread.Sleep(100);
            }
        }
        public void Dispose()
        {
            if (stopping) return;
            stopping = true;
            filled.Set();
            if (Thread.CurrentThread != thread) thread.Join();
            if (device == IntPtr.Zero) return;
            waveInReset(device);
            for (var i = 0; i < Pieces; i++) waveInUnprepareHeader(device, HeaderAt(i), headerSize);
            waveInClose(device);
            Marshal.FreeHGlobal(memory);
        }
    }
}
