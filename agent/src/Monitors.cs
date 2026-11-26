using System;
using System.Collections.Generic;
using System.Drawing;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace SupportIQ
{
    /// <summary>One display attached to the customer's PC.</summary>
    internal sealed class MonitorInfo
    {
        public int Index;
        public string Name;
        public bool Primary;
        public int X;
        public int Y;
        public int Width;
        public int Height;
    }

    /// <summary>
    /// Detects the PC's displays so IT can choose which monitor a session shares.
    /// The list is cached and refreshed when Windows reports a display change,
    /// so plugging in a monitor is picked up without restarting the agent.
    /// </summary>
    internal static class Monitors
    {
        private static readonly object Gate = new object();
        private static MonitorInfo[] _monitors = new MonitorInfo[0];
        private static string _header = "";

        public static void Initialize()
        {
            Refresh();
            try
            {
                SystemEvents.DisplaySettingsChanged += delegate { Refresh(); };
            }
            catch
            {
                // Display-change notifications are optional; the list is still
                // refreshed whenever the agent restarts.
            }
        }

        public static void Refresh()
        {
            MonitorInfo[] detected = Detect();
            string header = BuildHeader(detected);
            lock (Gate)
            {
                _monitors = detected;
                _header = header;
            }
        }

        private static MonitorInfo[] Detect()
        {
            Screen[] screens = Screen.AllScreens;
            List<MonitorInfo> result = new List<MonitorInfo>(screens.Length);
            for (int i = 0; i < screens.Length; i++)
            {
                Screen screen = screens[i];
                MonitorInfo info = new MonitorInfo();
                info.Index = i;
                info.Name = string.IsNullOrEmpty(screen.DeviceName) ? "Display " + (i + 1) : screen.DeviceName;
                info.Primary = screen.Primary;
                info.X = screen.Bounds.X;
                info.Y = screen.Bounds.Y;
                info.Width = screen.Bounds.Width;
                info.Height = screen.Bounds.Height;
                result.Add(info);
            }
            return result.ToArray();
        }

        public static MonitorInfo[] Snapshot()
        {
            lock (Gate)
            {
                return (MonitorInfo[])_monitors.Clone();
            }
        }

        /// <summary>
        /// Bounds of the display at <paramref name="index"/>. A missing monitor
        /// (unplugged, or an older session index) falls back to the primary
        /// screen so sharing never goes black.
        /// </summary>
        public static Rectangle BoundsFor(int index)
        {
            MonitorInfo[] snapshot = Snapshot();
            if (index >= 0 && index < snapshot.Length)
            {
                MonitorInfo monitor = snapshot[index];
                return new Rectangle(monitor.X, monitor.Y, monitor.Width, monitor.Height);
            }
            return Screen.PrimaryScreen != null ? Screen.PrimaryScreen.Bounds : Rectangle.Empty;
        }

        /// <summary>JSON shape understood by the server's device serializer.</summary>
        public static object[] JsonList()
        {
            MonitorInfo[] snapshot = Snapshot();
            List<object> result = new List<object>(snapshot.Length);
            foreach (MonitorInfo monitor in snapshot)
            {
                Dictionary<string, object> entry = new Dictionary<string, object>();
                entry["index"] = monitor.Index;
                entry["name"] = monitor.Name;
                entry["primary"] = monitor.Primary;
                entry["x"] = monitor.X;
                entry["y"] = monitor.Y;
                entry["width"] = monitor.Width;
                entry["height"] = monitor.Height;
                result.Add(entry);
            }
            return result.ToArray();
        }

        /// <summary>
        /// Base64 JSON for the X-Agent-Monitors header. Base64 keeps the value
        /// safe for HTTP even when a device name contains unusual characters.
        /// </summary>
        public static string Header()
        {
            lock (Gate)
            {
                return _header;
            }
        }

        private static string BuildHeader(MonitorInfo[] monitors)
        {
            if (monitors.Length == 0) return "";
            List<object> list = new List<object>(monitors.Length);
            foreach (MonitorInfo monitor in monitors)
            {
                Dictionary<string, object> entry = new Dictionary<string, object>();
                entry["index"] = monitor.Index;
                entry["name"] = monitor.Name;
                entry["primary"] = monitor.Primary;
                entry["x"] = monitor.X;
                entry["y"] = monitor.Y;
                entry["width"] = monitor.Width;
                entry["height"] = monitor.Height;
                list.Add(entry);
            }
            JavaScriptSerializer json = new JavaScriptSerializer();
            return Convert.ToBase64String(Encoding.UTF8.GetBytes(json.Serialize(list.ToArray())));
        }
    }
}
