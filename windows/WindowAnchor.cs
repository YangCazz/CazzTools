using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace CazzTools.Overlay
{
    public sealed class WindowTarget
    {
        public IntPtr Handle { get; private set; }
        public uint ProcessId { get; private set; }
        public int Left { get; private set; }
        public int Top { get; private set; }
        public int Right { get; private set; }
        public int Bottom { get; private set; }
        public int Dpi { get; private set; }

        internal WindowTarget(IntPtr handle, uint processId, int left, int top, int right, int bottom, int dpi)
        {
            Handle = handle;
            ProcessId = processId;
            Left = left;
            Top = top;
            Right = right;
            Bottom = bottom;
            Dpi = dpi;
        }
    }

    public static class WindowAnchor
    {
        private const uint Root = 2;
        private const uint RootOwner = 3;
        private const int WindowExtendedStyle = -20;
        private const int ToolWindowStyle = 0x00000080;
        private const int ExtendedFrameBounds = 9;
        private const int Cloaked = 14;
        private const uint QueryLimitedInformation = 0x1000;
        private const int NoPackage = 15700;
        private const int InsufficientBuffer = 122;
        private const uint NoActivate = 0x0010;
        private const uint NoOwnerZOrder = 0x0200;
        private static readonly IntPtr Topmost = new IntPtr(-1);
        private static readonly IntPtr PerMonitor = new IntPtr(-3);
        private static readonly IntPtr PerMonitorV2 = new IntPtr(-4);

        public static void EnablePerMonitorDpi()
        {
            try
            {
                SetProcessDpiAwarenessContext(PerMonitorV2);
            }
            catch (EntryPointNotFoundException)
            {
                // Windows 10 version 1607 supports the thread API and per-monitor v1.
            }

            EnterPerMonitorDpi();
        }

        public static WindowTarget GetTarget(IntPtr lastTarget, IntPtr overlay)
        {
            IntPtr foreground = GetForegroundWindow();
            if (foreground == IntPtr.Zero)
                return null;

            IntPtr window = GetAncestor(foreground, Root);
            IntPtr owner = GetAncestor(foreground, RootOwner);
            if (overlay != IntPtr.Zero)
            {
                uint foregroundProcess;
                GetWindowThreadProcessId(foreground, out foregroundProcess);
                if (foregroundProcess == GetCurrentProcessId() || owner == overlay)
                    return ReadWindow(lastTarget);
            }

            if (owner != IntPtr.Zero && owner != window)
            {
                // A Codex-owned dialog can take focus. Keep tracking its main window.
                WindowTarget ownerTarget = ReadWindow(owner);
                if (ownerTarget != null)
                    return ownerTarget;
            }

            return ReadWindow(window == IntPtr.Zero ? foreground : window);
        }

        public static bool PlaceNoActivate(IntPtr overlay, int x, int y, int width, int height)
        {
            uint processId;
            if (overlay == IntPtr.Zero || width <= 0 || height <= 0 ||
                GetWindowThreadProcessId(overlay, out processId) == 0 || processId != GetCurrentProcessId())
                return false;

            IntPtr previous = EnterPerMonitorDpi();
            try
            {
                return SetWindowPos(overlay, Topmost, x, y, width, height, NoActivate | NoOwnerZOrder);
            }
            finally
            {
                RestoreDpi(previous);
            }
        }

        private static WindowTarget ReadWindow(IntPtr window)
        {
            if (window == IntPtr.Zero || !IsWindowVisible(window) || IsIconic(window) ||
                (GetWindowLong(window, WindowExtendedStyle) & ToolWindowStyle) != 0 ||
                MonitorFromWindow(window, 0) == IntPtr.Zero)
                return null;

            int cloaked;
            if (DwmGetWindowAttribute(window, Cloaked, out cloaked, sizeof(int)) == 0 && cloaked != 0)
                return null;

            StringBuilder className = new StringBuilder(128);
            uint processId;
            if (GetClassName(window, className, className.Capacity) == 0 ||
                !String.Equals(className.ToString(), "Chrome_WidgetWin_1", StringComparison.Ordinal) ||
                GetWindowThreadProcessId(window, out processId) == 0 || !IsCodexProcess(processId))
                return null;

            Rect bounds;
            if (DwmGetWindowAttribute(window, ExtendedFrameBounds, out bounds, Marshal.SizeOf(typeof(Rect))) != 0)
            {
                IntPtr previous = EnterPerMonitorDpi();
                try
                {
                    if (!GetWindowRect(window, out bounds))
                        return null;
                }
                finally
                {
                    RestoreDpi(previous);
                }
            }

            if (bounds.Right - bounds.Left < 160 || bounds.Bottom - bounds.Top < 120)
                return null;

            return new WindowTarget(window, processId, bounds.Left, bounds.Top, bounds.Right, bounds.Bottom, ReadDpi(window));
        }

        private static bool IsCodexProcess(uint processId)
        {
            IntPtr process = OpenProcess(QueryLimitedInformation, false, processId);
            if (process == IntPtr.Zero)
                return false;

            try
            {
                string path = ReadImagePath(process);
                string executable = Path.GetFileName(path);
                if (!EqualsName(executable, "ChatGPT.exe") && !EqualsName(executable, "Codex.exe"))
                    return false;

                StringBuilder family = new StringBuilder(128);
                uint length = (uint)family.Capacity;
                int result = GetPackageFamilyName(process, ref length, family);
                if (result == 0)
                {
                    string name = family.ToString();
                    return EqualsName(name, "OpenAI.Codex_2p2nqsd0c76g0") ||
                        EqualsName(name, "OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0") ||
                        EqualsName(name, "OpenAI.ChatGPT_2p2nqsd0c76g0");
                }

                return result == NoPackage && IsStandaloneInstall(path);
            }
            finally
            {
                CloseHandle(process);
            }
        }

        private static string ReadImagePath(IntPtr process)
        {
            StringBuilder path = new StringBuilder(1024);
            uint length = (uint)path.Capacity;
            if (QueryFullProcessImageName(process, 0, path, ref length))
                return path.ToString();
            if (Marshal.GetLastWin32Error() != InsufficientBuffer)
                return null;

            path = new StringBuilder(32768);
            length = (uint)path.Capacity;
            return QueryFullProcessImageName(process, 0, path, ref length) ? path.ToString() : null;
        }

        private static bool IsStandaloneInstall(string path)
        {
            // A terminal launcher can also be named codex.exe. Match the desktop product.
            try
            {
                FileVersionInfo version = FileVersionInfo.GetVersionInfo(path);
                return (EqualsName(version.CompanyName, "OpenAI") ||
                    EqualsName(version.CompanyName, "OpenAI, L.L.C.") ||
                    EqualsName(version.CompanyName, "OpenAI OpCo, LLC")) &&
                    (EqualsName(version.ProductName, "ChatGPT") ||
                    EqualsName(version.ProductName, "Codex") ||
                    EqualsName(version.ProductName, "ChatGPT Desktop") ||
                    EqualsName(version.ProductName, "Codex Desktop"));
            }
            catch (IOException)
            {
                return false;
            }
            catch (UnauthorizedAccessException)
            {
                return false;
            }
            catch (System.ComponentModel.Win32Exception)
            {
                return false;
            }
        }

        private static bool EqualsName(string actual, string expected)
        {
            return String.Equals(actual, expected, StringComparison.OrdinalIgnoreCase);
        }

        private static int ReadDpi(IntPtr window)
        {
            try
            {
                uint dpi = GetDpiForWindow(window);
                return dpi > 0 ? (int)dpi : 96;
            }
            catch (EntryPointNotFoundException)
            {
                return 96;
            }
        }

        private static IntPtr EnterPerMonitorDpi()
        {
            try
            {
                IntPtr previous = SetThreadDpiAwarenessContext(PerMonitorV2);
                return previous == IntPtr.Zero ? SetThreadDpiAwarenessContext(PerMonitor) : previous;
            }
            catch (EntryPointNotFoundException)
            {
                return IntPtr.Zero;
            }
        }

        private static void RestoreDpi(IntPtr previous)
        {
            if (previous != IntPtr.Zero)
                SetThreadDpiAwarenessContext(previous);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Rect
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern IntPtr GetAncestor(IntPtr window, uint flags);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsWindowVisible(IntPtr window);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsIconic(IntPtr window);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
        private static extern int GetWindowLong(IntPtr window, int index);

        [DllImport("user32.dll")]
        private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect value, int size);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr window, StringBuilder name, int maxCount);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentProcessId();

        [DllImport("kernel32.dll")]
        private static extern IntPtr OpenProcess(uint desiredAccess, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint processId);

        [DllImport("kernel32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr handle);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint length);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int GetPackageFamilyName(IntPtr process, ref uint length, StringBuilder name);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetWindowRect(IntPtr window, out Rect bounds);

        [DllImport("user32.dll")]
        private static extern uint GetDpiForWindow(IntPtr window);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

        [DllImport("user32.dll")]
        private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    }
}
