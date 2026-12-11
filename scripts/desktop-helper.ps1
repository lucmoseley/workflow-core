$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing, System.Web.Extensions -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

namespace Wfc {
public static class Exec {
	[StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
	[StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
	[StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
	[StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
	[StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr extra; }
	[StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
	[StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
	delegate bool EnumProc(IntPtr h, IntPtr l);

	[DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
	[DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
	[DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
	[DllImport("user32.dll")] static extern bool AreDpiAwarenessContextsEqual(IntPtr a, IntPtr b);
	[DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
	[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
	[DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
	[DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
	[DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
	[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
	[DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
	[DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
	[DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
	[DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
	[DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
	[DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
	[DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO i);
	[DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
	[DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
	[DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
	[DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
	[DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
	[DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
	[DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
	[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetApplicationUserModelId(IntPtr p, ref uint len, StringBuilder id);

	static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
	static readonly string[] Patterns = { "Invoke", "Toggle", "SelectionItem", "SetValue", "ExpandCollapse" };
	// guess: lets the target take one event before the next is sent, #6308
	const int InputSettleMs = 20;
	// guess: a foreground change shows within a frame or three, #6308
	const int ForegroundSettleMs = 50;
	// guess: deeper than any UIA ancestry a window has, a stop on a cyclic tree, #6308
	const int MaxAncestors = 64;

	// a host that starts per-monitor v1 refuses the process-wide raise, #7703; each request may run on another thread
	static bool raised;

	public static string Handle(string request) {
		Dictionary<string, object> reply;
		if (raised) SetThreadDpiAwarenessContext(new IntPtr(-4));
		try {
			var req = (Dictionary<string, object>)Json.DeserializeObject(request);
			reply = Dispatch((string)req["op"], req);
			reply["ok"] = true;
		} catch (Exception e) {
			reply = new Dictionary<string, object>();
			reply["ok"] = false;
			reply["error"] = e.GetType().Name + ": " + e.Message + " at " + (e.StackTrace ?? "").Split('\n')[0].Trim();
		}
		return Json.Serialize(reply);
	}

	static Dictionary<string, object> Dispatch(string op, Dictionary<string, object> q) {
		switch (op) {
			case "dpi": return Dpi(q.ContainsKey("set") && (bool)q["set"]);
			case "launch": return Launch((string)q["appId"]);
			case "chrome": return Chrome((string)q["exe"], (string)q["profile"], Str(q, "url"));
			case "windows": return Bag("windows", Windows());
			case "focus": return Focus(H(q), Int(q, "minIdleMs"), (bool)q["keys"], OwnTick(q));
			case "facts": return Facts(H(q), Str(q, "path"));
			case "tree": return Tree(H(q), Int(q, "depth"), Int(q, "max"));
			case "act": return Act(H(q), (string)q["path"], (string)q["pattern"], Str(q, "value"));
			case "capture": return Capture(H(q), Str(q, "file"), q.ContainsKey("scale") ? Convert.ToDouble(q["scale"]) : 1.0);
			case "input": return Input(H(q), Int(q, "minIdleMs"), (object[])q["events"], OwnTick(q));
			case "close": return Close(H(q));
			default: throw new ArgumentException("no op " + op);
		}
	}

	static Dictionary<string, object> Bag(string k, object v) { var d = new Dictionary<string, object>(); d[k] = v; return d; }
	static IntPtr H(Dictionary<string, object> q) { return q["hwnd"] is string ? GetDesktopWindow() : new IntPtr(Convert.ToInt64(q["hwnd"])); }
	static int Int(Dictionary<string, object> q, string k) { return Convert.ToInt32(q[k]); }
	static string Str(Dictionary<string, object> q, string k) { return q.ContainsKey(k) && q[k] != null ? (string)q[k] : null; }
	static long OwnTick(Dictionary<string, object> q) { return q.ContainsKey("ownTick") && q["ownTick"] != null ? Convert.ToInt64(q["ownTick"]) : -1; }

	static string Awareness() {
		IntPtr c = GetThreadDpiAwarenessContext();
		if (AreDpiAwarenessContextsEqual(c, new IntPtr(-4))) return "per-monitor-v2";
		if (AreDpiAwarenessContextsEqual(c, new IntPtr(-3))) return "per-monitor";
		if (AreDpiAwarenessContextsEqual(c, new IntPtr(-2))) return "system";
		if (AreDpiAwarenessContextsEqual(c, new IntPtr(-1))) return "unaware";
		return "unknown";
	}

	static Dictionary<string, object> Dpi(bool set) {
		if (set) {
			SetProcessDpiAwarenessContext(new IntPtr(-4));
			SetThreadDpiAwarenessContext(new IntPtr(-4));
			raised = true;
		}
		return Bag("awareness", Awareness());
	}

	static Dictionary<string, object> Launch(string appId) {
		Process.Start(new ProcessStartInfo("explorer.exe", "\"shell:AppsFolder\\" + appId + "\"") { UseShellExecute = false });
		return new Dictionary<string, object>();
	}

	static Dictionary<string, object> Chrome(string exe, string profile, string url) {
		string args = "--profile-directory=\"" + profile + "\"" + (url == null ? "" : " \"" + url + "\"");
		Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false });
		return new Dictionary<string, object>();
	}

	static string ProcessName(uint pid) {
		try { return Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch (ArgumentException) { return ""; }
	}

	static string Aumid(uint pid) {
		IntPtr p = OpenProcess(0x1000, false, pid);
		if (p == IntPtr.Zero) return "";
		try {
			uint len = 512; var sb = new StringBuilder((int)len);
			return GetApplicationUserModelId(p, ref len, sb) == 0 ? sb.ToString() : "";
		} finally { CloseHandle(p); }
	}

	static Dictionary<string, object> WindowFacts(IntPtr h) {
		var cls = new StringBuilder(256); GetClassName(h, cls, 256);
		IntPtr hosted = cls.ToString() == "ApplicationFrameWindow" ? FindWindowEx(h, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null) : IntPtr.Zero;
		uint pid; GetWindowThreadProcessId(hosted != IntPtr.Zero ? hosted : h, out pid);
		var d = new Dictionary<string, object>();
		d["hwnd"] = (long)h; d["pid"] = (long)pid; d["process"] = ProcessName(pid);
		d["className"] = cls.ToString(); d["aumid"] = Aumid(pid);
		return d;
	}

	static List<object> Windows() {
		var list = new List<object>();
		EnumWindows((h, l) => {
			RECT r;
			if (IsWindowVisible(h) && GetWindowRect(h, out r) && r.Right > r.Left && r.Bottom > r.Top) list.Add(WindowFacts(h));
			return true;
		}, IntPtr.Zero);
		return list;
	}

	static uint IdleMs() {
		var i = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
		GetLastInputInfo(ref i);
		return unchecked((uint)Environment.TickCount - i.dwTime);
	}

	static uint LastTick() {
		var i = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
		GetLastInputInfo(ref i);
		return i.dwTime;
	}

	static bool Idle(int minIdleMs, long ownTick) { return IdleMs() >= minIdleMs || (long)LastTick() == ownTick; }

	static INPUT Key(ushort vk, ushort scan, uint flags) {
		var i = new INPUT { type = 1 };
		i.u.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags };
		return i;
	}

	static INPUT Mouse(uint flags) {
		var i = new INPUT { type = 0 };
		i.u.mi = new MOUSEINPUT { dwFlags = flags };
		return i;
	}

	static void Send(params INPUT[] inputs) {
		SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
		Thread.Sleep(InputSettleMs);
	}

	static void Tap(ushort vk) { Send(Key(vk, 0, 0), Key(vk, 0, 2)); }

	static bool Raise(IntPtr h) {
		if (IsIconic(h)) ShowWindow(h, 9);
		IntPtr fg = GetForegroundWindow();
		uint ignored;
		uint fgThread = GetWindowThreadProcessId(fg, out ignored), me = GetCurrentThreadId();
		bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
		try { BringWindowToTop(h); SetForegroundWindow(h); }
		finally { if (attached) AttachThreadInput(me, fgThread, false); }
		Thread.Sleep(ForegroundSettleMs);
		return GetForegroundWindow() == h;
	}

	static Dictionary<string, object> Focus(IntPtr h, int minIdleMs, bool keys, long ownTick) {
		var d = new Dictionary<string, object>();
		d["tapped"] = false;
		if (!IsWindow(h)) { d["focused"] = false; d["why"] = "gone"; return d; }
		if (GetForegroundWindow() == h || Raise(h)) { d["focused"] = true; return d; }
		if (!keys) { d["focused"] = false; d["why"] = "refused_keys"; return d; }
		if (!Idle(minIdleMs, ownTick)) { d["focused"] = false; d["why"] = "idle"; return d; }
		Tap(0x12);
		d["tapped"] = true;
		SetForegroundWindow(h);
		Thread.Sleep(ForegroundSettleMs);
		bool ok = GetForegroundWindow() == h;
		Tap(0x1B);
		d["tick"] = (long)LastTick();
		d["focused"] = ok;
		if (!ok) d["why"] = "foreground";
		return d;
	}

	static AutomationElement Resolve(IntPtr h, string path) {
		var el = AutomationElement.FromHandle(h);
		if (string.IsNullOrEmpty(path)) return el;
		var walker = TreeWalker.ControlViewWalker;
		foreach (var part in path.Split('.')) {
			int n = int.Parse(part);
			el = walker.GetFirstChild(el);
			for (int i = 0; i < n && el != null; i++) el = walker.GetNextSibling(el);
			if (el == null) throw new ArgumentException("no element at " + path);
		}
		return el;
	}

	static Dictionary<string, object> Brief(AutomationElement el) {
		var d = new Dictionary<string, object>();
		var ct = el.Current.ControlType;
		d["type"] = ct == null || ct.ProgrammaticName == null ? "" : ct.ProgrammaticName.Replace("ControlType.", "");
		d["automationId"] = el.Current.AutomationId;
		d["className"] = el.Current.ClassName;
		return d;
	}

	static List<object> Chain(AutomationElement el) {
		var chain = new List<object>();
		var walker = TreeWalker.RawViewWalker;
		for (int i = 0; el != null && el != AutomationElement.RootElement && i < MaxAncestors; i++) {
			chain.Add(Brief(el));
			el = walker.GetParent(el);
		}
		return chain;
	}

	static IntPtr TopWindow(AutomationElement el) {
		var walker = TreeWalker.RawViewWalker;
		IntPtr top = IntPtr.Zero;
		for (int i = 0; el != null && el != AutomationElement.RootElement && i < MaxAncestors; i++) {
			int n = el.Current.NativeWindowHandle;
			if (n != 0) top = new IntPtr(n);
			el = walker.GetParent(el);
		}
		return top;
	}

	static Dictionary<string, object> Facts(IntPtr h, string path) {
		var d = WindowFacts(h);
		var ids = new List<object>();
		var walker = TreeWalker.ControlViewWalker;
		for (var k = walker.GetFirstChild(AutomationElement.FromHandle(h)); k != null; k = walker.GetNextSibling(k)) ids.Add(k.Current.AutomationId);
		d["childIds"] = ids;
		var focused = AutomationElement.FocusedElement;
		d["focusInWindow"] = focused != null && TopWindow(focused) == h;
		d["focusChain"] = focused != null && (bool)d["focusInWindow"] ? Chain(focused) : new List<object>();
		if (path != null) {
			var el = Resolve(h, path);
			d["targetChain"] = Chain(el);
			var r = el.Current.BoundingRectangle;
			d["offscreen"] = el.Current.IsOffscreen || r.IsEmpty;
			d["centre"] = r.IsEmpty ? null : new object[] { (int)(r.X + r.Width / 2), (int)(r.Y + r.Height / 2) };
		}
		return d;
	}

	static object PatternOf(AutomationElement el, string name) {
		AutomationPattern p =
			name == "Invoke" ? InvokePattern.Pattern :
			name == "Toggle" ? TogglePattern.Pattern :
			name == "SelectionItem" ? SelectionItemPattern.Pattern :
			name == "SetValue" ? ValuePattern.Pattern : ExpandCollapsePattern.Pattern;
		object o;
		return el.TryGetCurrentPattern(p, out o) ? o : null;
	}

	static Dictionary<string, object> Element(AutomationElement el, string path, int depth) {
		var c = el.Current;
		var d = Brief(el);
		d["path"] = path; d["depth"] = depth; d["name"] = c.Name; d["enabled"] = c.IsEnabled;
		d["focused"] = c.HasKeyboardFocus;
		var r = c.BoundingRectangle;
		d["rect"] = r.IsEmpty ? null : new object[] { (int)r.X, (int)r.Y, (int)r.Width, (int)r.Height };
		var has = new List<object>();
		foreach (var name in Patterns) {
			var p = PatternOf(el, name);
			if (p == null) continue;
			if (name == "SetValue" && ((ValuePattern)p).Current.IsReadOnly) continue;
			has.Add(name);
			if (name == "Toggle") d["toggle"] = ((TogglePattern)p).Current.ToggleState.ToString();
			if (name == "SelectionItem") d["selected"] = ((SelectionItemPattern)p).Current.IsSelected;
			if (name == "ExpandCollapse") d["expand"] = ((ExpandCollapsePattern)p).Current.ExpandCollapseState.ToString();
		}
		d["patterns"] = has;
		return d;
	}

	static Dictionary<string, object> Tree(IntPtr h, int maxDepth, int max) {
		var list = new List<object>();
		bool truncated = false;
		var walker = TreeWalker.ControlViewWalker;
		var stack = new Stack<Tuple<AutomationElement, string, int>>();
		stack.Push(Tuple.Create(AutomationElement.FromHandle(h), "", 0));
		while (stack.Count > 0) {
			if (list.Count >= max) { truncated = true; break; }
			var t = stack.Pop();
			list.Add(Element(t.Item1, t.Item2, t.Item3));
			if (t.Item3 >= maxDepth) { if (walker.GetFirstChild(t.Item1) != null) truncated = true; continue; }
			var kids = new List<AutomationElement>();
			for (var k = walker.GetFirstChild(t.Item1); k != null; k = walker.GetNextSibling(k)) kids.Add(k);
			for (int i = kids.Count - 1; i >= 0; i--)
				stack.Push(Tuple.Create(kids[i], t.Item2 == "" ? i.ToString() : t.Item2 + "." + i, t.Item3 + 1));
		}
		var d = Bag("elements", list);
		d["truncated"] = truncated;
		return d;
	}

	static Dictionary<string, object> Act(IntPtr h, string path, string pattern, string value) {
		var el = Resolve(h, path);
		var p = PatternOf(el, pattern);
		if (p == null) throw new InvalidOperationException("the element offers no " + pattern + " pattern");
		if (pattern == "Invoke") ((InvokePattern)p).Invoke();
		else if (pattern == "Toggle") ((TogglePattern)p).Toggle();
		else if (pattern == "SelectionItem") ((SelectionItemPattern)p).Select();
		else if (pattern == "SetValue") ((ValuePattern)p).SetValue(value ?? "");
		else if (value == "collapse") ((ExpandCollapsePattern)p).Collapse();
		else ((ExpandCollapsePattern)p).Expand();
		return new Dictionary<string, object>();
	}

	static Dictionary<string, object> Capture(IntPtr h, string file, double scale) {
		RECT r;
		if (!GetWindowRect(h, out r)) throw new InvalidOperationException("the window has no rectangle");
		int w = r.Right - r.Left, ht = r.Bottom - r.Top;
		using (var full = new Bitmap(w, ht, PixelFormat.Format32bppArgb)) {
			using (var g = Graphics.FromImage(full)) {
				if (h == GetDesktopWindow()) g.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(w, ht));
				else { IntPtr dc = g.GetHdc(); try { PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); } }
			}
			var d = new Dictionary<string, object>();
			d["width"] = w; d["height"] = ht;
			int sw = Math.Max(1, (int)(w * scale)), sh = Math.Max(1, (int)(ht * scale));
			if (file != null)
				using (var small = Scaled(full, sw, sh)) small.Save(file, ImageFormat.Png);
			d["savedWidth"] = sw; d["savedHeight"] = sh;
			var gray = new List<object>();
			using (var tiny = Scaled(full, 9, 8))
				for (int y = 0; y < 8; y++)
					for (int x = 0; x < 9; x++) {
						var px = tiny.GetPixel(x, y);
						gray.Add((int)(0.299 * px.R + 0.587 * px.G + 0.114 * px.B));
					}
			d["gray"] = gray;
			return d;
		}
	}

	static Bitmap Scaled(Bitmap src, int w, int h) {
		var b = new Bitmap(w, h, PixelFormat.Format32bppArgb);
		using (var g = Graphics.FromImage(b)) {
			g.InterpolationMode = InterpolationMode.HighQualityBicubic;
			g.DrawImage(src, 0, 0, w, h);
		}
		return b;
	}

	static Dictionary<string, object> Input(IntPtr h, int minIdleMs, object[] events, long ownTick) {
		var d = new Dictionary<string, object>();
		int done = 0;
		string stopped = null;
		IntPtr prior = GetForegroundWindow();
		POINT cursor; GetCursorPos(out cursor);
		bool moved = false, sent = false;
		if (!Idle(minIdleMs, ownTick)) stopped = "idle";
		else if (prior != h) {
			var f = Focus(h, minIdleMs, true, ownTick);
			sent = (bool)f["tapped"];
			if (!(bool)f["focused"]) stopped = (string)f["why"];
		}
		uint tick = LastTick();
		if (stopped == null)
			foreach (Dictionary<string, object> e in events) {
				if (GetForegroundWindow() != h) { stopped = "foreground"; break; }
				if (LastTick() != tick) { stopped = "founder_input"; break; }
				string kind = (string)e["kind"];
				if (kind == "click") {
					var at = (object[])e["at"];
					SetCursorPos(Convert.ToInt32(at[0]), Convert.ToInt32(at[1]));
					moved = true;
					bool right = (string)e["button"] == "right";
					Send(Mouse(right ? 0x0008u : 0x0002u), Mouse(right ? 0x0010u : 0x0004u));
				} else if (kind == "char") {
					var ch = (string)e["char"];
					if (ch == "\n") Tap(0x0D);
					else if (ch == "\t") Tap(0x09);
					else foreach (char u in ch) Send(Key(0, u, 0x0004), Key(0, u, 0x0004 | 0x0002));
				} else {
					var mods = (object[])e["mods"];
					foreach (var m in mods) Send(Key((ushort)Convert.ToInt32(m), 0, 0));
					Tap((ushort)Convert.ToInt32(e["vk"]));
					for (int i = mods.Length - 1; i >= 0; i--) Send(Key((ushort)Convert.ToInt32(mods[i]), 0, 2));
				}
				done++;
				tick = LastTick();
			}
		if (moved) SetCursorPos(cursor.X, cursor.Y);
		bool restored = prior == h || prior == IntPtr.Zero || (IsWindow(prior) && Raise(prior));
		d["done"] = done; d["stopped"] = stopped; d["restored"] = restored;
		d["tick"] = sent || done > 0 ? (object)(long)tick : null;
		return d;
	}

	static Dictionary<string, object> Close(IntPtr h) {
		var el = AutomationElement.FromHandle(h);
		object p;
		if (!el.TryGetCurrentPattern(WindowPattern.Pattern, out p)) throw new InvalidOperationException("the window offers no Window pattern");
		((WindowPattern)p).Close();
		return new Dictionary<string, object>();
	}
}
}
'@

function global:Invoke-Wfc([string]$b64) {
	$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
	if (($json | ConvertFrom-Json).op -eq 'startApps') {
		$reply = ConvertTo-Json -Compress -InputObject @{ ok = $true; appIds = @(Get-StartApps | ForEach-Object { $_.AppID }) }
	} else { $reply = [Wfc.Exec]::Handle($json) }
	[Console]::Out.WriteLine($reply)
	[Console]::Out.WriteLine('@@wfc-desktop-end@@')
	[Console]::Out.Flush()
}
[Console]::Out.WriteLine('@@wfc-desktop-end@@')
[Console]::Out.Flush()
