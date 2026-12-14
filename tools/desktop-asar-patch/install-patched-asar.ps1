<#
.SYNOPSIS
  Install a patched app.asar into the DeepSeek Harness installation.

.DESCRIPTION
  Backs up the current app.asar, swaps in the patched one, and verifies the
  result before reporting success. Rolls back automatically on any failure.

  Verification is semantic rather than hash-pinned: a patched archive must carry
  the perf-patch markers, and an unpatched one must not. Hashes differ between
  machines because the build randomizes CSS class names, so they cannot be
  compared across builds.

  Close every DeepSeek Harness process first; the running host holds app.asar
  open.

.EXAMPLE
  pwsh -File .\install-patched-asar.ps1 -Patched .\app.asar.patched
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Patched,
  [string]$InstallDir = 'D:\deepseek-harness\resources'
)

$ErrorActionPreference = 'Stop'

$target = Join-Path $InstallDir 'app.asar'
$backup = Join-Path $InstallDir 'app.asar.bak-before-perf-patch'

# Markers that only the patched client bundles emit.
$markers = @(
  'data-chat-head-spacer',
  'orderMaxAnchor',
  'appendedKeys',
  'maxAnchorOf',
  'appendPlan',
  'locationAgnosticUpdate',
  'restructureTurns',
  'scopedSeqsByTurn'
)

function Get-Sha([string]$Path) { (Get-FileHash -Path $Path -Algorithm SHA256).Hash }

<#
  Read an archive entry's text without extracting the whole archive.
  Returns $null when the entry is absent.
#>
function Read-ArchiveEntry([string]$Archive, [string]$EntryPath) {
  $stream = [System.IO.File]::OpenRead($Archive)
  try {
    $head = New-Object byte[] 16
    [void]$stream.Read($head, 0, 16)
    $headerSize = [BitConverter]::ToUInt32($head, 4)
    $strLen = [BitConverter]::ToUInt32($head, 12)
    $headerBuf = New-Object byte[] $strLen
    [void]$stream.Read($headerBuf, 0, $strLen)
    $header = [System.Text.Encoding]::UTF8.GetString($headerBuf) | ConvertFrom-Json
    $dataBase = 8 + $headerSize

    $segments = $EntryPath -split '/'
    $node = $header
    foreach ($segment in $segments) {
      $next = $node.files.$segment
      if ($null -eq $next) { return $null }
      $node = $next
    }
    if ($null -eq $node.size) { return $null }

    $buf = New-Object byte[] $node.size
    $stream.Position = $dataBase + [int64]$node.offset
    [void]$stream.Read($buf, 0, $node.size)
    return [System.Text.Encoding]::UTF8.GetString($buf)
  }
  finally { $stream.Dispose() }
}

function Test-PatchMarkers([string]$Archive) {
  $chat = Read-ArchiveEntry $Archive 'dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js'
  $conv = Read-ArchiveEntry $Archive 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js'
  if ($null -eq $chat -or $null -eq $conv) { return @{ Ok = $false; Missing = @('client bundles not found') } }

  $combined = $chat + $conv
  $missing = @($markers | Where-Object { -not $combined.Contains($_) })
  return @{ Ok = ($missing.Count -eq 0); Missing = $missing }
}

Write-Host '1. Preconditions'
if (-not (Test-Path $Patched)) { throw "patched archive not found: $Patched" }
if (-not (Test-Path $target)) { throw "installed app.asar not found: $target" }

$patchedCheck = Test-PatchMarkers $Patched
if (-not $patchedCheck.Ok) {
  throw "the patched archive is missing perf-patch markers: $($patchedCheck.Missing -join ', ')"
}
Write-Host "   patched archive verified (all $($markers.Count) markers present)"

$currentCheck = Test-PatchMarkers $target
if ($currentCheck.Ok) {
  Write-Host '   installed archive is already patched; nothing to do.'
  return
}
Write-Host '   installed archive is stock; proceeding'

# The running host keeps app.asar open, so the swap below would fail on a locked
# file. Stop with a clear message instead of failing mid-swap. A host that is
# running but has not yet loaded the bundle can still block the rename, so treat
# every live process as a blocker.
$running = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($running) {
  throw "DeepSeek Harness is still running (PID $($running.Id -join ', ')). Close it completely, including the tray icon, then rerun. Verify with: Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue"
}

Write-Host '2. Backing up'
$currentSha = Get-Sha $target
if (Test-Path $backup) {
  Write-Host "   backup already exists: $backup"
}
else {
  Copy-Item -Path $target -Destination $backup
  if ((Get-Sha $backup) -ne $currentSha) { throw 'backup verification failed' }
  Write-Host "   backup written: $backup"
}

Write-Host '3. Swapping'
try {
  Copy-Item -Path $Patched -Destination $target -Force
  $afterCheck = Test-PatchMarkers $target
  if (-not $afterCheck.Ok) { throw "post-swap verification failed: $($afterCheck.Missing -join ', ')" }
  Write-Host '   swap verified.'
}
catch {
  Write-Host "   swap failed: $($_.Exception.Message)"
  Write-Host '   rolling back...'
  Copy-Item -Path $backup -Destination $target -Force
  $rolledBack = Test-PatchMarkers $target
  if ($rolledBack.Ok) { throw 'ROLLBACK RESTORED A PATCHED ARCHIVE - inspect manually' }
  Write-Host '   rollback verified; the install is unchanged.'
  throw
}

Write-Host ''
Write-Host 'Done. Start DeepSeek Harness to use the patched build.'
Write-Host "To undo: copy '$backup' over '$target' while the host is closed."
