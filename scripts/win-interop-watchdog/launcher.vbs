' Runs watchdog.ps1 with no console window at all, then boots the WSL VM if it
' is down (#4057).
' Task Scheduler's "hidden" option still flashes a console briefly; wscript
' does not, so a check every 2 minutes stays genuinely invisible.
Dim shell, here
Set shell = CreateObject("WScript.Shell")
here = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
shell.Run "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & here & "watchdog.ps1""", 0, False
KeepWslUp
RestartIfPending

Sub RestartIfPending()
	' ruled, #7482 Q1
	Const FIRST_MIN = 660
	Const END_MIN = 840
	Const WARN_S = 300
	' guess, #7482: a flag still set after 2 restarts in a day is stuck, not pending
	Const MAX_PER_DAY = 2
	Const HKLM = &H80000002
	Dim nowMin, reg, names, types, pending, wmi, os, boot, fso, logPath, f, line, today, todayCount, window, rc
	nowMin = Hour(Now) * 60 + Minute(Now)
	If nowMin < FIRST_MIN Or nowMin > END_MIN - WARN_S \ 60 Then Exit Sub

	' EnumValues returns 0 where the key exists, values or none:
	' https://learn.microsoft.com/en-us/previous-versions/windows/desktop/regprov/enumvalues-method-in-class-stdregprov
	Set reg = GetObject("winmgmts:{impersonationLevel=impersonate}!\\.\root\default:StdRegProv")
	pending = (reg.EnumValues(HKLM, "SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired", names, types) = 0)
	If Not pending Then pending = (reg.EnumValues(HKLM, "SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending", names, types) = 0)
	If Not pending Then Exit Sub

	Set wmi = GetObject("winmgmts:\\.\root\cimv2")
	For Each os In wmi.ExecQuery("SELECT LastBootUpTime FROM Win32_OperatingSystem")
		boot = os.LastBootUpTime
	Next
	Set fso = CreateObject("Scripting.FileSystemObject")
	logPath = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\wsl-restart-window.log"
	today = Year(Now) & "-" & Right("0" & Month(Now), 2) & "-" & Right("0" & Day(Now), 2)
	todayCount = 0
	If fso.FileExists(logPath) Then
		Set f = fso.OpenTextFile(logPath, 1)
		Do Until f.AtEndOfStream
			line = f.ReadLine
			If InStr(line, " boot " & boot & " ") > 0 Then
				f.Close
				Exit Sub
			End If
			If Left(line, 10) = today Then todayCount = todayCount + 1
		Loop
		f.Close
	End If
	If todayCount >= MAX_PER_DAY Then Exit Sub

	window = (FIRST_MIN \ 60) & ":" & Right("0" & (FIRST_MIN Mod 60), 2) & "-" & (END_MIN \ 60) & ":" & Right("0" & (END_MIN Mod 60), 2)
	rc = shell.Run("shutdown.exe /g /t " & WARN_S & " /d p:2:17 /c ""A Windows update needs a restart. Restarting in " & (WARN_S \ 60) & " minutes, inside the " & window & " window. To cancel until the next boot, run: shutdown /a""", 0, True)
	If rc <> 0 Then Exit Sub
	Set f = fso.OpenTextFile(logPath, 8, True)
	f.WriteLine today & " " & Right("0" & Hour(Now), 2) & ":" & Right("0" & Minute(Now), 2) & " boot " & boot & " restart pending; restarting in " & WARN_S & " s"
	f.Close
End Sub

' Starts the default distro when no vmmemWSL process exists. The distro then
' stays up on its own (.wslconfig instanceIdleTimeout=-1) and systemd's
' refill-loop-boot.service resumes the loop. While any wsl.exe runs without a
' vmmemWSL a boot is pending, and none is started beside it, so a hung WSL
' service cannot pile up wsl.exe processes.
' Residual: a failing start is visible only in wsl-keepalive.log, which nothing
' surfaces; a capped tick writes nothing; and the log is never trimmed (at most
' 144 lines a day while the VM will not stay up).
Sub KeepWslUp()
	' A first guess, unmeasured: 3 starts across 15 ticks of the 2-minute task
	' is a VM that will not stay up, not one slow boot.
	Const MAX_STARTS = 3
	Const WINDOW_S = 1800
	' Untraced: past the compaction task's 2-hour limit, with room to spare.
	Const COMPACT_MAX_MIN = 180
	Dim marker, wmi, fso, logPath, nowS, recent, f, stamp, age, digits
	Set wmi = GetObject("winmgmts:\\.\root\cimv2")
	If wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name = 'vmmemWSL'").Count > 0 Then Exit Sub
	If wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name = 'wsl.exe'").Count > 0 Then Exit Sub

	Set fso = CreateObject("Scripting.FileSystemObject")
	' compact-disk.ps1 holds WSL down while this marker is fresh (#5044). A
	' run killed before it deletes the marker is booted past COMPACT_MAX_MIN.
	marker = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\wsl-compact.running"
	If fso.FileExists(marker) Then
		If DateDiff("n", fso.GetFile(marker).DateLastModified, Now) < COMPACT_MAX_MIN Then Exit Sub
	End If
	logPath = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\wsl-keepalive.log"
	' Any fixed recent epoch works: it keeps the seconds count small.
	nowS = DateDiff("s", #1/1/2026#, Now)
	Set digits = New RegExp
	digits.Pattern = "^[0-9]{1,10}$"
	recent = 0
	If fso.FileExists(logPath) Then
		Set f = fso.OpenTextFile(logPath, 1)
		Do Until f.AtEndOfStream
			stamp = Split(f.ReadLine & " ", " ")(0)
			If digits.Test(stamp) Then
				' A stamp ahead of now (a clock set back, a zone change) is not recent.
				age = nowS - CDbl(stamp)
				If age >= 0 And age < WINDOW_S Then recent = recent + 1
			End If
		Loop
		f.Close
	End If
	If recent >= MAX_STARTS Then Exit Sub

	Set f = fso.OpenTextFile(logPath, 8, True)
	f.WriteLine nowS & " " & Now & " vmmemWSL absent; starting the default distro"
	f.Close
	shell.Run "wsl.exe --exec /bin/true", 0, False
End Sub
