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

' Takes a pending update restart between 11:00 and 14:00, while the founder is
' at the laptop, instead of leaving it to Windows' own choice of the night
' (#7482). Active hours of 14:00-08:00, set by the installer, keep Windows'
' own restart inside 08:00-14:00. shutdown /g re-arms ARSO and gives
' a 5-minute warning that `shutdown /a` cancels; it is scheduled at most once
' a day, so a cancel holds until the next day's window.
Sub RestartIfPending()
	' The founder's window, 11:00-14:00 (#7482); the last start leaves the
	' 5-minute warning inside it.
	Const FIRST_MIN = 660
	Const LAST_MIN = 835
	Const WARN_S = 300
	Const HKLM = &H80000002
	Dim nowMin, reg, names, types, pending, fso, logPath, f, today
	nowMin = Hour(Now) * 60 + Minute(Now)
	If nowMin < FIRST_MIN Or nowMin > LAST_MIN Then Exit Sub

	' EnumValues returns 0 only where the key exists, whether or not it holds a value.
	Set reg = GetObject("winmgmts:{impersonationLevel=impersonate}!\\.\root\default:StdRegProv")
	pending = (reg.EnumValues(HKLM, "SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired", names, types) = 0)
	If Not pending Then pending = (reg.EnumValues(HKLM, "SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending", names, types) = 0)
	If Not pending Then Exit Sub

	Set fso = CreateObject("Scripting.FileSystemObject")
	logPath = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\wsl-restart-window.log"
	today = Year(Now) & "-" & Right("0" & Month(Now), 2) & "-" & Right("0" & Day(Now), 2)
	If fso.FileExists(logPath) Then
		Set f = fso.OpenTextFile(logPath, 1)
		Do Until f.AtEndOfStream
			If Left(f.ReadLine, 10) = today Then
				f.Close
				Exit Sub
			End If
		Loop
		f.Close
	End If

	Set f = fso.OpenTextFile(logPath, 8, True)
	f.WriteLine today & " " & Right("0" & Hour(Now), 2) & ":" & Right("0" & Minute(Now), 2) & " restart pending; restarting in " & WARN_S & " s"
	f.Close
	shell.Run "shutdown.exe /g /t " & WARN_S & " /d p:2:17 /c ""A Windows update needs a restart. Restarting in 5 minutes inside the 11:00-14:00 window. To cancel until tomorrow, run: shutdown /a""", 0, False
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
