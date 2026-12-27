param([Parameter(Mandatory = $true)][int]$WaitSeconds)
$ErrorActionPreference = 'Stop'
# guess: under a second between the founder's copy and the read, #8524
$PollMs = 700

function Read-Code {
	$text = Get-Clipboard -Raw -ErrorAction SilentlyContinue
	if ($text -match '^\s*([\w-]{20,}#[\w-]{20,})\s*$') { return $Matches[1] }
}

$before = Read-Code
'READY'
$waited = [Diagnostics.Stopwatch]::StartNew()
while ($waited.Elapsed.TotalSeconds -lt $WaitSeconds) {
	$code = Read-Code
	if ($code -and $code -ne $before) { "CODE $code"; return }
	Start-Sleep -Milliseconds $PollMs
}
