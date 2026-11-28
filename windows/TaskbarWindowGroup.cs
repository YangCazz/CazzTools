using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace CazzTools.Embedded
{
    public sealed class TaskbarWindowGroup : IDisposable
    {
        private const uint OwnerWindow = 4;
        private const int WindowStyle = -16;
        private const int ExtendedWindowStyle = -20;
        private const int ChildWindow = 0x40000000;
        private const int ToolWindow = 0x00000080;
        private const int NoActivate = 0x08000000;
        private const int CloakedAttribute = 14;
        private const string CodexWindowClass = "Chrome_WidgetWin_1";

        private static readonly PropertyKey AppIdKey = new PropertyKey
        {
            FormatId = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),
            PropertyId = 5
        };

        private readonly Process child;
        private readonly uint childId;
        private readonly string appId;
        private readonly Dictionary<IntPtr, OriginalWindow> applied = new Dictionary<IntPtr, OriginalWindow>();
        private bool disposed;

        public TaskbarWindowGroup(Process child, string appId)
        {
            if (child == null)
                throw new ArgumentNullException("child");
            if (String.IsNullOrWhiteSpace(appId) || appId.Length > 128)
                throw new ArgumentException("A taskbar AppUserModelId must contain 1 to 128 characters.", "appId");

            this.child = child;
            childId = (uint)child.Id;
            this.appId = appId;
        }

        public int AppliedCount
        {
            get { return applied.Count; }
        }

        public void Refresh()
        {
            if (disposed)
                return;
            if (!ChildIsRunning())
            {
                applied.Clear();
                return;
            }

            var closed = new List<IntPtr>();
            foreach (var entry in applied)
            {
                if (GetChildWindowThread(entry.Key) != entry.Value.ThreadId)
                    closed.Add(entry.Key);
            }
            foreach (IntPtr window in closed)
                applied.Remove(window);

            EnumWindows(VisitWindow, IntPtr.Zero);
        }

        public void Dispose()
        {
            if (disposed)
                return;
            disposed = true;

            foreach (var entry in applied)
            {
                IntPtr window = entry.Key;
                OriginalWindow original = entry.Value;
                if (GetChildWindowThread(window) != original.ThreadId)
                    continue;

                WithWindowStore(window, delegate(IPropertyStore store)
                {
                    AppIdValue current;
                    if (TryReadAppId(store, out current) &&
                        current.IsEqualTo(appId) &&
                        GetChildWindowThread(window) == original.ThreadId)
                        WriteAppId(store, original.AppId);
                });
            }
            applied.Clear();
        }

        private bool VisitWindow(IntPtr window, IntPtr unused)
        {
            if (applied.ContainsKey(window))
                return true;

            uint threadId = GetChildWindowThread(window);
            if (threadId == 0 || !IsNormalCodexWindow(window))
                return true;

            WithWindowStore(window, delegate(IPropertyStore store)
            {
                AppIdValue original;
                if (TryReadAppId(store, out original) &&
                    !original.IsEqualTo(appId) &&
                    GetChildWindowThread(window) == threadId &&
                    WriteAppId(store, new AppIdValue { Type = VarEnum.VT_LPWSTR, Text = appId }))
                    applied.Add(window, new OriginalWindow { ThreadId = threadId, AppId = original });
            });
            return true;
        }

        private bool ChildIsRunning()
        {
            try
            {
                return !child.HasExited;
            }
            catch (InvalidOperationException)
            {
                return false;
            }
            catch (System.ComponentModel.Win32Exception)
            {
                return false;
            }
        }

        private uint GetChildWindowThread(IntPtr window)
        {
            uint processId;
            uint threadId = GetWindowThreadProcessId(window, out processId);
            return threadId != 0 && processId == childId && ChildIsRunning() ? threadId : 0;
        }

        private static bool IsNormalCodexWindow(IntPtr window)
        {
            if (!IsWindowVisible(window) || GetWindow(window, OwnerWindow) != IntPtr.Zero ||
                (GetWindowLong(window, WindowStyle) & ChildWindow) != 0 ||
                (GetWindowLong(window, ExtendedWindowStyle) & (ToolWindow | NoActivate)) != 0)
                return false;

            var className = new StringBuilder(64);
            if (GetClassName(window, className, className.Capacity) == 0 ||
                !String.Equals(className.ToString(), CodexWindowClass, StringComparison.Ordinal))
                return false;

            int cloaked;
            return DwmGetWindowAttribute(window, CloakedAttribute, out cloaked, sizeof(int)) == 0 && cloaked == 0;
        }

        private static void WithWindowStore(IntPtr window, Action<IPropertyStore> access)
        {
            try
            {
                IPropertyStore store = null;
                try
                {
                    Guid iid = typeof(IPropertyStore).GUID;
                    if (SHGetPropertyStoreForWindow(window, ref iid, out store) >= 0 && store != null)
                        access(store);
                }
                finally
                {
                    if (store != null)
                        Marshal.ReleaseComObject(store);
                }
            }
            catch (ExternalException)
            {
                // A window can close or reject a shell property call during enumeration.
            }
            catch (InvalidComObjectException)
            {
                // The property store is no longer available.
            }
        }

        private static bool TryReadAppId(IPropertyStore store, out AppIdValue appId)
        {
            appId = new AppIdValue();
            var value = new PropertyVariant();
            var key = AppIdKey;
            try
            {
                if (store.GetValue(ref key, out value) < 0)
                    return false;

                VarEnum type = (VarEnum)value.Type;
                if (type != VarEnum.VT_EMPTY && type != VarEnum.VT_LPWSTR)
                    return false;

                appId.Type = type;
                if (type == VarEnum.VT_LPWSTR)
                    appId.Text = Marshal.PtrToStringUni(value.Value);
                return true;
            }
            finally
            {
                PropVariantClear(ref value);
            }
        }

        private static bool WriteAppId(IPropertyStore store, AppIdValue appId)
        {
            var value = new PropertyVariant { Type = (ushort)appId.Type };
            var key = AppIdKey;
            try
            {
                if (appId.Type == VarEnum.VT_LPWSTR && appId.Text != null)
                    value.Value = Marshal.StringToCoTaskMemUni(appId.Text);

                // A window's property store writes immediately and does not require Commit.
                return store.SetValue(ref key, ref value) >= 0;
            }
            finally
            {
                PropVariantClear(ref value);
            }
        }

        private struct AppIdValue
        {
            public VarEnum Type;
            public string Text;

            public bool IsEqualTo(string candidate)
            {
                return Type == VarEnum.VT_LPWSTR && String.Equals(Text, candidate, StringComparison.Ordinal);
            }
        }

        private struct OriginalWindow
        {
            public uint ThreadId;
            public AppIdValue AppId;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PropertyKey
        {
            public Guid FormatId;
            public uint PropertyId;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PropertyVariant
        {
            public ushort Type;
            public ushort Reserved1;
            public ushort Reserved2;
            public ushort Reserved3;
            public IntPtr Value;
            // The native union also contains vector types with two pointer-sized fields.
            public IntPtr Padding;
        }

        [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
        private interface IPropertyStore
        {
            [PreserveSig]
            int GetCount(out uint count);

            [PreserveSig]
            int GetAt(uint index, out PropertyKey key);

            [PreserveSig]
            int GetValue(ref PropertyKey key, out PropertyVariant value);

            [PreserveSig]
            int SetValue(ref PropertyKey key, ref PropertyVariant value);

            [PreserveSig]
            int Commit();
        }

        private delegate bool WindowEnumerator(IntPtr window, IntPtr parameter);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumWindows(WindowEnumerator callback, IntPtr parameter);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsWindowVisible(IntPtr window);

        [DllImport("user32.dll")]
        private static extern IntPtr GetWindow(IntPtr window, uint command);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
        private static extern int GetWindowLong(IntPtr window, int index);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr window, StringBuilder className, int capacity);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);

        [DllImport("shell32.dll")]
        private static extern int SHGetPropertyStoreForWindow(
            IntPtr window, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);

        [DllImport("ole32.dll")]
        private static extern int PropVariantClear(ref PropertyVariant value);
    }
}
