# Το παράθυρο «Γίνεται ενημέρωση». Το ανοίγει το update-helper.js. Διαβάζει την κατάσταση από
# αρχείο και, αφού κλείσει η εφαρμογή, τρέχει τον εγκαταστάτη. Windows PowerShell 5.1.
# Κωδικός εξόδου: 10 = ο χρήστης διάλεξε κλείσιμο χωρίς ενημέρωση, 2 = απέτυχε ο εγκαταστάτης.
param(
  [switch]$Launch,
  [string]$AppName,
  [string]$StatusFile,
  [string]$ShownFile,
  [string]$LogFile,
  [int]$AppPid
)
$ErrorActionPreference = 'Stop'

# Μία παράμετρος με τους κανόνες εισαγωγικών των Windows (διαδρομές με κενά).
function ConvertTo-Argument([string]$value) {
  if ($value -ne '' -and $value -notmatch '[\s"]') { return $value }
  $escaped = $value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
  return '"' + $escaped + '"'
}

if ($Launch) {
  # Το ίδιο το παράθυρο τρέχει σε δεύτερη διεργασία: ό,τι ξεκινά από εδώ δεν κλείνει μαζί με την εφαρμογή.
  # Αυτή η πρώτη διεργασία περιμένει μόνο για να δώσει στην εφαρμογή τον κωδικό εξόδου.
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = [System.Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
  $list = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, '-AppName', $AppName,
    '-StatusFile', $StatusFile, '-ShownFile', $ShownFile, '-LogFile', $LogFile, '-AppPid', "$AppPid")
  $info.Arguments = ($list | ForEach-Object { ConvertTo-Argument $_ }) -join ' '
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $window = [System.Diagnostics.Process]::Start($info)
  $window.WaitForExit()
  exit $window.ExitCode
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

function Write-Log([string]$text) {
  try { [IO.File]::AppendAllText($LogFile, (Get-Date -Format o) + ' ' + $text + "`r`n") } catch {}
}

# $null όταν το αρχείο λείπει ή γράφεται εκείνη τη στιγμή: ξαναδιαβάζεται στον επόμενο χτύπο.
function Read-Status {
  try {
    $stream = New-Object IO.FileStream($StatusFile, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
    try { return ((New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)).ReadToEnd() | ConvertFrom-Json) }
    finally { $stream.Dispose() }
  } catch { return $null }
}

# Η εφαρμογή που μας άνοιξε. Κρατάμε το ίδιο το process, ώστε να μη μας ξεγελάσει ένα PID που ξαναδόθηκε.
$app = $null
try { $app = [Diagnostics.Process]::GetProcessById($AppPid); $null = $app.Handle } catch {}
function Test-App {
  if ($null -eq $app) { return $false }
  try { return (-not $app.HasExited) } catch { return $false }
}

$downloadFailed = 'Δεν κατέβηκε η ενημέρωση. Θα ξαναδοκιμάσω την επόμενη φορά.'
$installFailed = 'Η ενημέρωση δεν ολοκληρώθηκε. Θα ξαναδοκιμάσω την επόμενη φορά.'
$script:screen = ''          # download, install ή error
$script:code = 0
$script:closing = $false
$script:installer = $null
$script:waitingSince = $null

[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Γίνεται ενημέρωση'
$form.ClientSize = New-Object System.Drawing.Size(470, 190)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.Font = New-Object System.Drawing.Font('Segoe UI', 10)

function New-Label([int]$top, [int]$height) {
  $label = New-Object System.Windows.Forms.Label
  $label.Left = 20; $label.Top = $top; $label.Width = 430; $label.Height = $height
  $form.Controls.Add($label)
  return $label
}
$heading = New-Label 14 24
$heading.Text = $AppName
$heading.Font = New-Object System.Drawing.Font('Segoe UI', 11, [System.Drawing.FontStyle]::Bold)
$main = New-Label 44 24
$bar = New-Object System.Windows.Forms.ProgressBar
$bar.Left = 20; $bar.Top = 74; $bar.Width = 430; $bar.Height = 16
$form.Controls.Add($bar)
$note = New-Label 100 40
$button = New-Object System.Windows.Forms.Button
$button.AutoSize = $true
$button.Height = 30
$button.Top = 148
$form.Controls.Add($button)

function Set-Button([string]$text) {
  $button.Visible = [bool]$text
  if ($text) { $button.Text = $text; $button.Left = 450 - $button.PreferredSize.Width }
}
function Get-Note($status) {
  if ($status.relaunch) { return 'Η εφαρμογή θα ανοίξει ξανά μόλις τελειώσει η ενημέρωση.' }
  return 'Η εφαρμογή θα κλείσει μόλις τελειώσει η ενημέρωση.'
}
function Show-Download($status) {
  if ($script:screen -ne 'download') { Write-Log 'phase download'; $script:screen = 'download'; Set-Button 'Κλείσιμο χωρίς ενημέρωση' }
  $percent = [Math]::Max(0, [Math]::Min(100, [int]$status.percent))
  $main.Text = "Νέα έκδοση $($status.version) · Λήψη $percent%"
  $note.Text = Get-Note $status
  $bar.Value = $percent
}
function Show-Install($status) {
  if ($script:screen -eq 'install') { return }
  Write-Log 'phase install'
  $script:screen = 'install'
  $main.Text = "Νέα έκδοση $($status.version) · Γίνεται εγκατάσταση…"
  $note.Text = Get-Note $status
  $bar.Style = 'Marquee'
  Set-Button ''
}
function Show-Failure([string]$text, [int]$code) {
  $script:screen = 'error'
  $script:code = $code
  $bar.Visible = $false
  $note.Visible = $false
  $main.Height = 80
  $main.Text = $text
  Set-Button 'Κλείσιμο'
}
function Close-Window([int]$code) {
  $script:code = $code
  $script:closing = $true
  $timer.Stop()
  $form.Close()
}

# Χωρίς -Wait: αυτό θα περίμενε και την εφαρμογή που ο εγκαταστάτης ξανανοίγει.
function Start-Installer($status) {
  try {
    $arguments = (@($status.args) | ForEach-Object { ConvertTo-Argument $_ }) -join ' '
    $script:installer = Start-Process -FilePath $status.installer -ArgumentList $arguments -PassThru
    $null = $script:installer.Handle   # χωρίς αυτό το ExitCode μένει κενό
  } catch {
    Write-Log "install failed $($_.Exception.Message)"
    Show-Failure $installFailed 2
  }
}

function Step-Window {
  if ($script:installer) {
    if (-not $script:installer.HasExited) { return }
    $result = $script:installer.ExitCode
    $script:installer = $null
    if ($result -eq 0) { Write-Log 'installed'; Close-Window 0 }
    else { Write-Log "install failed $result"; Show-Failure $installFailed 2 }
    return
  }
  # Πρώτα αν ζει η εφαρμογή και μετά η κατάσταση: ό,τι έγραψε πριν κλείσει θα το δούμε.
  $alive = Test-App
  $status = Read-Status
  if ($null -eq $status) { return }
  if ($status.phase -eq 'cancelled') { Close-Window 0; return }
  if ($script:screen -eq 'error') { return }
  if ($status.phase -eq 'failed' -or ($status.phase -eq 'download' -and -not $alive)) {
    Write-Log 'failed'
    Show-Failure $downloadFailed 0
    return
  }
  if ($status.phase -eq 'download') { Show-Download $status; return }
  Show-Install $status
  if (-not $status.installer) {
    if (-not $alive) { Write-Log 'install failed no installer'; Show-Failure $installFailed 2 }
    return
  }
  # Ο εγκαταστάτης ξεκινά αφού κλείσει η εφαρμογή. Αν εκείνη κολλήσει, μετά από ένα λεπτό την κλείνει ο ίδιος.
  if ($null -eq $script:waitingSince) { $script:waitingSince = Get-Date }
  if (-not $alive -or ((Get-Date) - $script:waitingSince).TotalSeconds -gt 60) { Start-Installer $status }
}

$first = Read-Status
if ($first -and $first.phase -eq 'cancelled') {
  Remove-Item -LiteralPath $StatusFile -Force -ErrorAction SilentlyContinue
  exit 0
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 300
$timer.Add_Tick({ try { Step-Window } catch { Write-Log "error $($_.Exception.Message)" } })

$button.Add_Click({ if ($script:screen -eq 'download') { Close-Window 10 } else { Close-Window $script:code } })
$form.Add_FormClosing({
  param($source, $e)
  if ($script:closing -or $e.CloseReason -eq [System.Windows.Forms.CloseReason]::WindowsShutDown) { return }
  if ($script:screen -eq 'download') { $script:code = 10 }
  elseif ($script:screen -eq 'install') { $e.Cancel = $true }   # η εγκατάσταση δεν διακόπτεται
})
$form.Add_Shown({
  try { Step-Window } catch { Write-Log "error $($_.Exception.Message)" }
  try { [IO.File]::WriteAllText($ShownFile, '') } catch { Write-Log "error $($_.Exception.Message)" }
  $form.Activate()
  if (-not $script:closing) { $timer.Start() }
})

[void]$form.ShowDialog()
$timer.Stop()
Remove-Item -LiteralPath $StatusFile, $ShownFile -Force -ErrorAction SilentlyContinue
exit $script:code
