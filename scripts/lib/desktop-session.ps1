param(
	[string]$Argv,
	[int]$RelayMs,
	[string]$Spec
)
$Started = [Diagnostics.Stopwatch]::StartNew()
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
namespace Wfc {
public static class DesktopSession {
	[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
	public static string Quote(string s) {
		if (s.Length > 0 && s.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return s;
		var b = new System.Text.StringBuilder("\"");
		int slashes = 0;
		foreach (var c in s) {
			if (c == '\\') { slashes++; continue; }
			b.Append('\\', c == '"' ? slashes * 2 + 1 : slashes).Append(c);
			slashes = 0;
		}
		return b.Append('\\', slashes * 2).Append('"').ToString();
	}
	public static async System.Threading.Tasks.Task Pump(System.IO.Stream from, System.IO.Stream to, int size) {
		var buffer = new byte[size];
		int n;
		while ((n = await from.ReadAsync(buffer, 0, buffer.Length)) > 0) {
			await to.WriteAsync(buffer, 0, n);
			await to.FlushAsync();
		}
	}
}
}
'@

# guess: a fiftieth of the interactive task's measured 2.3-3.0 s start, #8190
$PollMs = 50
# guess: twice the longest hook budget a relay gives up within (PreToolUse's 30 s), #8190
$StaleMs = 60000
# guess: a desktop task that started its command has connected well inside this, #8347
$ConnectMs = 10000 # ruling:R8347-1
# guess: a finished command's last output crosses a local pipe in milliseconds; a window it left open holds the copy for good, #8347
$DrainMs = 1000 # ruling:R8347-1
$Prefix = 'wfc-desktop-session-'
$NoConsole = [uint32]::MaxValue
$Pipes = 'in', 'out', 'err', 'exit'
# guess: a page of a pipe's buffer, the size .NET picks when given none, #8347
$BufferBytes = 4096

function Read-Base64Json($Text) {
	return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Text)) | ConvertFrom-Json
}

function New-StartInfo([string[]]$Command) {
	$info = New-Object Diagnostics.ProcessStartInfo $Command[0]
	$info.Arguments = (@($Command | Select-Object -Skip 1) | ForEach-Object { [Wfc.DesktopSession]::Quote($_) }) -join ' '
	$info.UseShellExecute = $false
	return $info
}

function Invoke-Here([string[]]$Command) {
	$p = [Diagnostics.Process]::Start((New-StartInfo $Command))
	$p.WaitForExit()
	return $p.ExitCode
}

function Clear-Stale {
	$cutoff = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $StaleMs
	foreach ($task in @(Get-ScheduledTask -TaskName "$Prefix*" -ErrorAction SilentlyContinue)) {
		$born = 0
		if ([long]::TryParse(($task.TaskName.Substring($Prefix.Length) -split '-')[0], [ref]$born) -and $born -le $cutoff) {
			Unregister-ScheduledTask -TaskName $task.TaskName -Confirm:$false -ErrorAction SilentlyContinue
		}
	}
}

function Assert-SignedIn($Console) {
	if ($Console -eq $NoConsole -or -not @(Get-Process explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $Console })) {
		throw "nobody is signed in to the desktop"
	}
}

function Start-DesktopTask($Name, [string[]]$Command) {
	$spec = @{ argv = $Command; pipe = $Name; parent = $PID } | ConvertTo-Json -Compress
	$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($spec))
	$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Spec $encoded"
	$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
	$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
	Register-ScheduledTask -TaskName $Name -Action $action -Principal $principal -Settings $settings | Out-Null
	Start-ScheduledTask -TaskName $Name
}

function Wait-Connected($Servers) {
	$waits = @($Servers | ForEach-Object { $_.WaitForConnectionAsync() })
	while (@($waits | Where-Object { -not $_.IsCompleted }).Count -gt 0) {
		if ($Started.ElapsedMilliseconds -gt $RelayMs) { throw "the desktop's session did not start the command in $RelayMs ms" }
		Start-Sleep -Milliseconds $PollMs
	}
	foreach ($w in $waits) { $w.Wait() }
}

function Invoke-InDesktop([string[]]$Command) {
	if ($RelayMs -le 0) { throw "outside the desktop's session the relay needs -RelayMs" }
	Clear-Stale
	$name = $Prefix + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + '-' + [guid]::NewGuid().ToString('N')
	$dir = @{ in = 'Out'; out = 'In'; err = 'In'; exit = 'In' }
	$security = New-Object IO.Pipes.PipeSecurity
	$security.AddAccessRule((New-Object IO.Pipes.PipeAccessRule ([Security.Principal.WindowsIdentity]::GetCurrent().User), 'FullControl', 'Allow'))
	$server = @{}
	foreach ($p in $Pipes) {
		$server[$p] = New-Object IO.Pipes.NamedPipeServerStream "$name-$p", $dir[$p], 1, 'Byte', 'Asynchronous', $BufferBytes, $BufferBytes, $security
	}
	try {
		Start-DesktopTask $name $Command
		try { Wait-Connected $server.Values } finally { Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }
		$stdin = [Wfc.DesktopSession]::Pump([Console]::OpenStandardInput(), $server.in, $BufferBytes)
		$copies = @(
			[Wfc.DesktopSession]::Pump($server.out, [Console]::OpenStandardOutput(), $BufferBytes),
			[Wfc.DesktopSession]::Pump($server.err, [Console]::OpenStandardError(), $BufferBytes)
		)
		$inOpen = $true
		while (@($copies | Where-Object { -not $_.IsCompleted }).Count -gt 0) {
			if ($inOpen -and $stdin.IsCompleted) { $server.in.Dispose(); $inOpen = $false }
			Start-Sleep -Milliseconds $PollMs
		}
		$code = (New-Object IO.StreamReader $server.exit).ReadToEnd()
		if ($code -notmatch '^-?\d+$') { throw "the desktop's session gave no exit code" }
		return [int]$code
	} finally {
		foreach ($s in $server.Values) { $s.Dispose() }
	}
}

function Invoke-ForRelay($Request) {
	$client = @{}
	$dir = @{ in = 'In'; out = 'Out'; err = 'Out'; exit = 'Out' }
	foreach ($p in $Pipes) {
		$client[$p] = New-Object IO.Pipes.NamedPipeClientStream '.', "$($Request.pipe)-$p", $dir[$p], 'Asynchronous'
		$client[$p].Connect($ConnectMs)
	}
	$parent = [Diagnostics.Process]::GetProcessById($Request.parent)
	$info = New-StartInfo ([string[]]$Request.argv)
	$info.RedirectStandardInput = $true
	$info.RedirectStandardOutput = $true
	$info.RedirectStandardError = $true
	$info.CreateNoWindow = $true
	$p = [Diagnostics.Process]::Start($info)
	$feed = [Wfc.DesktopSession]::Pump($client.in, $p.StandardInput.BaseStream, $BufferBytes)
	$copies = @(
		[Wfc.DesktopSession]::Pump($p.StandardOutput.BaseStream, $client.out, $BufferBytes),
		[Wfc.DesktopSession]::Pump($p.StandardError.BaseStream, $client.err, $BufferBytes)
	)
	$fed = $false
	while (-not $p.HasExited) {
		if ($parent.HasExited -or @($copies | Where-Object { $_.IsFaulted }).Count -gt 0) { $p.Kill(); break }
		if (-not $fed -and $feed.IsCompleted) { $p.StandardInput.Close(); $fed = $true }
		Start-Sleep -Milliseconds $PollMs
	}
	$p.WaitForExit()
	try { [void][Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]$copies, $DrainMs) } catch { [Console]::Error.WriteLine("desktop-session: a stream copy failed: $($_.Exception.InnerException.Message)") }
	foreach ($c in 'in', 'out', 'err') { $client[$c].Dispose() }
	$bytes = [Text.Encoding]::ASCII.GetBytes([string]$p.ExitCode)
	$client.exit.Write($bytes, 0, $bytes.Length)
	$client.exit.Dispose()
}

if ($Spec) { return Invoke-ForRelay (Read-Base64Json $Spec) }
if (-not $Argv) { throw "usage: desktop-session.ps1 -Argv <base64 JSON argv> -RelayMs <ms>" }
$command = [string[]](Read-Base64Json $Argv)
try {
	$console = [Wfc.DesktopSession]::WTSGetActiveConsoleSessionId()
	if ((Get-Process -Id $PID).SessionId -eq $console) { exit (Invoke-Here $command) }
	Assert-SignedIn $console
	exit (Invoke-InDesktop $command)
} catch {
	[Console]::Error.WriteLine("desktop-session: $($_.Exception.Message)")
	exit 1
}
