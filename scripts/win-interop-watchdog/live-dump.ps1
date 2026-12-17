# powershell.exe -File live-dump.ps1 -Dump       takes a live kernel dump, appending a dumps.log line
# powershell.exe -File live-dump.ps1 -Register   (elevated) registers the task that runs -Dump
# powershell.exe -File live-dump.ps1 -Check      prints `ok`, or `missing: <what>`
param(
	[switch]$Dump,
	[switch]$Register,
	[switch]$Check
)
$ErrorActionPreference = 'Stop'
$dir = 'C:\diag\5743'
$dumpsLog = Join-Path $dir 'dumps.log'
$taskName = 'PFN watch live dump'
$SeDebugPrivilege = 20
$SysDbgGetLiveKernelDump = 37
$LiveSystemDump = 0x161
$taskArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" -Dump"

function Write-Line([string]$log, [string]$m) { Add-Content -Path $log -Value "$(Get-Date -Format s) $m" -Encoding UTF8 }

function Get-Missing {
	$t = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
	if (-not $t -or $t.Actions[0].Arguments -ne $taskArgs) { return "task '$taskName'" }
	return $null
}

if ($Check) {
	$missing = Get-Missing
	if ($null -eq $missing) { Write-Output 'ok' } else { Write-Output "missing: $missing" }
	exit 0
}

if ($Register) {
	trap { Write-Line (Join-Path $dir 'register.log') "failed error=$($_.Exception.Message -replace '\s+', '_')"; exit 1 }
	New-Item -ItemType Directory -Force -Path (Join-Path $dir 'dumps') | Out-Null
	$who = [Security.Principal.WindowsIdentity]::GetCurrent().Name
	$principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Highest
	$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $taskArgs
	# guess, #7712
	$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
	Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Description 'workflow-core#7712: a live kernel dump, started by pfn-watch.mts through schtasks /Run.' -Force | Out-Null
	$missing = Get-Missing
	if ($null -ne $missing) { Write-Error "still missing: $missing" }
	Write-Host "Registered: $taskName. Log: $dumpsLog"
	exit 0
}

if (-not $Dump) { Write-Error 'give -Dump, -Register or -Check' }
try {
	# NtSystemDebugControl's SYSDBG_LIVEDUMP_CONTROL, version 1:
	# https://github.com/winsiderss/phnt/blob/master/ntexapi.h
	Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WfcLiveDump {
	[StructLayout(LayoutKind.Sequential)]
	public struct Control {
		public uint Version; public uint BugCheckCode;
		public UIntPtr Param1; public UIntPtr Param2; public UIntPtr Param3; public UIntPtr Param4;
		public IntPtr DumpFileHandle; public IntPtr CancelEventHandle;
		public uint Flags; public uint AddPagesControl;
	}
	[DllImport("ntdll.dll")]
	public static extern int RtlAdjustPrivilege(int privilege, [MarshalAs(UnmanagedType.U1)] bool enable, [MarshalAs(UnmanagedType.U1)] bool currentThread, [MarshalAs(UnmanagedType.U1)] out bool wasEnabled);
	[DllImport("ntdll.dll")]
	public static extern int NtSystemDebugControl(int command, ref Control input, int inputLength, IntPtr output, int outputLength, out int returnLength);
}
'@
	$path = Join-Path $dir ("dumps\watch-{0}.dmp" -f (Get-Date -Format 'yyMMdd-HHmmss'))
	$was = $false
	$priv = [WfcLiveDump]::RtlAdjustPrivilege($SeDebugPrivilege, $true, $false, [ref]$was)
	if ($priv -ne 0) { Write-Line $dumpsLog ('failed step=privilege status=0x{0:X8}' -f $priv); exit 1 }
	$file = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
	try {
		$ctl = New-Object WfcLiveDump+Control
		$ctl.Version = 1
		$ctl.BugCheckCode = $LiveSystemDump
		$ctl.DumpFileHandle = $file.SafeFileHandle.DangerousGetHandle()
		$ctl.Flags = 0 # ruling:R7738-877
		$ret = 0
		$status = [WfcLiveDump]::NtSystemDebugControl($SysDbgGetLiveKernelDump, [ref]$ctl, [Runtime.InteropServices.Marshal]::SizeOf($ctl), [IntPtr]::Zero, 0, [ref]$ret)
	}
	finally { $file.Close() }
	$bytes = (Get-Item $path).Length
	if ($status -ne 0 -or $bytes -eq 0) {
		Remove-Item $path -ErrorAction SilentlyContinue
		Write-Line $dumpsLog ('failed step=dump status=0x{0:X8} bytes={1}' -f $status, $bytes)
		exit 1
	}
	Write-Line $dumpsLog "ok path=$path bytes=$bytes"
}
catch {
	Write-Line $dumpsLog "failed step=script error=$($_.Exception.Message -replace '\s+', '_')"
	exit 1
}
