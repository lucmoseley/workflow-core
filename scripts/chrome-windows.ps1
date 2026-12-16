param(
	[Parameter(Position = 0)][string]$Mode,
	[Parameter(Position = 1, ValueFromRemainingArguments = $true)][long[]]$Hwnds = @(),
	[string]$Out,
	[int]$RelayMs
)
$Started = [Diagnostics.Stopwatch]::StartNew()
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

# guess: a fiftieth of the relay's measured 2.3-3.0 s round trip, #8190
$PollMs = 50
# guess: twice the longest hook budget a relay gives up within (PreToolUse's 30 s), #8190
$StaleMs = 60000
$Prefix = 'wfc-chrome-windows-'

function Clear-Stale {
	$cutoff = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $StaleMs
	foreach ($task in @(Get-ScheduledTask -TaskName "$Prefix*" -ErrorAction SilentlyContinue)) {
		$born = 0
		if (-not [long]::TryParse(($task.TaskName.Substring($Prefix.Length) -split '-')[0], [ref]$born) -or $born -gt $cutoff) { continue }
		Stop-ScheduledTask -TaskName $task.TaskName -ErrorAction SilentlyContinue
		Unregister-ScheduledTask -TaskName $task.TaskName -Confirm:$false -ErrorAction SilentlyContinue
	}
	Get-ChildItem -Path $env:TEMP -Filter "$Prefix*" -ErrorAction SilentlyContinue |
		Where-Object { $_.LastWriteTimeUtc -lt [DateTime]::UtcNow.AddMilliseconds(-$StaleMs) } |
		Remove-Item -Force -ErrorAction SilentlyContinue
}

function Invoke-InDesktop {
	if ($RelayMs -le 0) { throw "outside the desktop's session the relay needs -RelayMs" }
	Clear-Stale
	$name = $Prefix + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + '-' + [guid]::NewGuid().ToString('N')
	$file = Join-Path $env:TEMP "$name.json"
	$argv = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", $Mode) + @($Hwnds | ForEach-Object { "$_" }) + @('-Out', "`"$file`"")
	$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ("--headless powershell.exe " + ($argv -join ' '))
	$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
	$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::FromMilliseconds($StaleMs))
	Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
	try {
		Start-ScheduledTask -TaskName $name
		while (-not (Test-Path $file)) {
			if ($Started.ElapsedMilliseconds -gt $RelayMs) { throw "the desktop-session task wrote nothing in $RelayMs ms" }
			Start-Sleep -Milliseconds $PollMs
		}
		$text = [IO.File]::ReadAllText($file)
	} finally {
		Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
		Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
		Remove-Item -Force -ErrorAction SilentlyContinue $file, "$file.part"
	}
	$reply = $text | ConvertFrom-Json
	if ($reply.error) { throw "in the desktop's session: $($reply.error)" }
	return $text
}

function Invoke-ChromeWindows {
	if ((Get-Process -Id $PID).SessionId -ne [Wfc.ChromeWindows]::WTSGetActiveConsoleSessionId()) {
		if ($Out) { throw "the task ran outside the desktop's session too" }
		return Invoke-InDesktop
	}
	$reply = @{}
	if ($Mode -eq 'close') { $reply.posted = @([Wfc.ChromeWindows]::Close($Hwnds)) }
	$reply.processes = @(Get-Process chrome -ErrorAction SilentlyContinue).Count
	$reply.windows = @([Wfc.ChromeWindows]::List())
	return $reply | ConvertTo-Json -Compress -Depth 4
}

if ($Mode -ne 'list' -and $Mode -ne 'close') { throw "usage: chrome-windows.ps1 list | close <hwnd>... -RelayMs <ms>" }
if (-not $Out) { return Invoke-ChromeWindows }
try { $json = Invoke-ChromeWindows } catch { $json = @{ error = $_.Exception.Message } | ConvertTo-Json -Compress }
[IO.File]::WriteAllText("$Out.part", $json, (New-Object System.Text.UTF8Encoding $false))
Move-Item -Force "$Out.part" $Out
