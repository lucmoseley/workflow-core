$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace Wfc {
public static class ChromeWindows {
	delegate bool EnumProc(IntPtr h, IntPtr l);
	[DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
	[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
	[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
	[DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
	[DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
	const uint WM_CLOSE = 0x10;

	static bool IsChrome(uint pid) {
		try { return Process.GetProcessById((int)pid).ProcessName.Equals("chrome", StringComparison.OrdinalIgnoreCase); }
		catch { return false; }
	}

	// guess: 1024 characters hold any window title Chrome sets, #8188
	const int TitleChars = 1024;
	static string Title(IntPtr h) { var t = new StringBuilder(TitleChars); GetWindowText(h, t, TitleChars); return t.ToString(); }

	static bool IsBrowserWindow(IntPtr h) {
		var cls = new StringBuilder(256); GetClassName(h, cls, 256);
		if (cls.ToString() != "Chrome_WidgetWin_1" || !IsWindowVisible(h) || Title(h) == "") return false;
		uint pid; GetWindowThreadProcessId(h, out pid);
		return IsChrome(pid);
	}

	public static List<object> List() {
		var list = new List<object>();
		EnumWindows((h, l) => {
			if (IsBrowserWindow(h)) list.Add(new Dictionary<string, object> { { "hwnd", (long)h }, { "title", Title(h) } });
			return true;
		}, IntPtr.Zero);
		return list;
	}

	public static List<long> Close(long[] hwnds) {
		var posted = new List<long>();
		foreach (var n in hwnds) {
			var h = new IntPtr(n);
			if (IsBrowserWindow(h) && PostMessage(h, WM_CLOSE, IntPtr.Zero, IntPtr.Zero)) posted.Add(n);
		}
		return posted;
	}
}
}
'@

$mode = $args[0]
$own = (Get-Process -Id $PID).SessionId
$desktop = $own -eq [Wfc.ChromeWindows]::WTSGetActiveConsoleSessionId()
$out = @{ session = $own; desktop = $desktop }
if ($mode -eq 'close') {
	$hwnds = [long[]]@($args | Select-Object -Skip 1)
	$out.posted = @()
	if ($desktop) { $out.posted = @([Wfc.ChromeWindows]::Close($hwnds)) }
} elseif ($mode -ne 'list') {
	throw "usage: chrome-windows.ps1 list | close <hwnd>..."
}
$out.processes = @(Get-Process chrome -ErrorAction SilentlyContinue).Count
$out.windows = $null
if ($desktop) { $out.windows = @([Wfc.ChromeWindows]::List()) }
$out | ConvertTo-Json -Compress -Depth 4
