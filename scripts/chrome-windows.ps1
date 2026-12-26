param(
	[Parameter(Position = 0)][string]$Mode,
	[Parameter(Position = 1, ValueFromRemainingArguments = $true)][long[]]$Hwnds = @(),
	[string]$Exe,
	[string]$ProfileDirectory,
	[string]$App,
	[string]$Url,
	[int]$WaitMs
)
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

	[StructLayout(LayoutKind.Sequential, Pack = 4)] struct PropertyKey { public Guid Format; public uint Id; }
	[StructLayout(LayoutKind.Sequential)] struct PropVariant { public ushort Type, R1, R2, R3; public IntPtr Value, Rest; }
	[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
	interface IPropertyStore {
		[PreserveSig] int GetCount(out uint count);
		[PreserveSig] int GetAt(uint index, out PropertyKey key);
		[PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
	}
	[DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr h, ref Guid iid, out IPropertyStore store);
	[DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);
	const ushort VT_LPWSTR = 31;

	static string AppUserModelId(IntPtr h) {
		var iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
		IPropertyStore store;
		if (SHGetPropertyStoreForWindow(h, ref iid, out store) != 0) return "";
		try {
			var key = new PropertyKey { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = 5 };
			PropVariant value;
			if (store.GetValue(ref key, out value) != 0) return "";
			var id = value.Type == VT_LPWSTR ? Marshal.PtrToStringUni(value.Value) : "";
			PropVariantClear(ref value);
			return id;
		} finally { Marshal.ReleaseComObject(store); }
	}

	public static List<object> List() {
		var list = new List<object>();
		EnumWindows((h, l) => {
			if (IsBrowserWindow(h)) list.Add(new Dictionary<string, object> { { "hwnd", (long)h }, { "title", Title(h) }, { "app", AppUserModelId(h) } });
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

# guess: a tenth of the 4 s a cold Chrome was measured to take, #8188
$PollMs = 400
if ($Mode -notin 'list', 'close', 'open', 'wake') { throw "usage: chrome-windows.ps1 list | close <hwnd>... | wake -Exe <path> -ProfileDirectory <dir> -App <id> -WaitMs <ms> | open -Exe <path> -ProfileDirectory <dir> -App <id> -Url <url> -WaitMs <ms>" }
$reply = @{}
$shown = @([Wfc.ChromeWindows]::List())
$had = @($shown | ForEach-Object { $_.hwnd })
$ownChrome = @($shown | Where-Object { $_.app -eq 'Chrome' -or $_.app -like 'Chrome.UserData.*' })
$launchArgs = @("--profile-directory=`"$ProfileDirectory`"")
# #8580
$reply.windowless = $Mode -eq 'wake' -and $ownChrome.Count -gt 0
if ($reply.windowless) {
	Start-Process -FilePath $Exe -ArgumentList ($launchArgs + '--no-startup-window')
} elseif ($Mode -in 'open', 'wake') {
	$launchArgs += '--new-window'
	if ($Url) { $launchArgs += "`"$Url`"" }
	$reply.wasRunning = @(Get-Process chrome -ErrorAction SilentlyContinue).Count -gt 0
	$launched = Start-Process -FilePath $Exe -ArgumentList $launchArgs -PassThru
	# Windows PowerShell reads ExitCode as null unless the handle was taken before the exit:
	# https://stackoverflow.com/a/23797762
	$null = $launched.Handle
	$waited = [Diagnostics.Stopwatch]::StartNew()
	do {
		Start-Sleep -Milliseconds $PollMs
		$reply.opened = [Wfc.ChromeWindows]::List() | Where-Object { $_.app -eq $App -and $_.hwnd -notin $had } | Select-Object -First 1
		$reply.exit = if ($launched.HasExited) { $launched.ExitCode } else { $null }
	} until ($reply.opened -or $reply.exit -or $waited.ElapsedMilliseconds -ge $WaitMs)
}
if ($Mode -eq 'close') { $reply.posted = @([Wfc.ChromeWindows]::Close($Hwnds)) }
$reply.processes = @(Get-Process chrome -ErrorAction SilentlyContinue).Count
$reply.windows = @([Wfc.ChromeWindows]::List())
$reply | ConvertTo-Json -Compress -Depth 4
