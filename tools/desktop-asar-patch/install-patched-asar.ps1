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

# Markers that only the patched bundles emit, keyed by archive entry.
$markerSpecs = @(
  @{ Entry = 'lib/main.js'; Markers = @('accept-encoding', 'identity', 'public, max-age=31536000, immutable') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js'; Markers = @('fastRealpath', 'realCache', 'return pkg.manifest') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-host-directory-picker-auto/lib/index.js'; Markers = @('linuxChooser: process.platform') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js'; Markers = @('toolsUnchanged', 'snapshotAndFreezeTimedChunk', 'isPlainDeltaNumber') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/assistant-stream.js'; Markers = @('snapshotAndFreezeTimedChunk', 'isPlainDeltaNumber') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/content.js'; Markers = @('toolsUnchanged') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-util-values/lib/index.js'; Markers = @('deeplyFrozenObjects') },
  @{ Entry = 'node_modules/@deepseek-ai/dsh-util-values/lib/index.js'; Markers = @('deeplyFrozenObjects') },
  @{ Entry = 'node_modules/@deepseek-ai/dsh-util-values/lib/types/index.js'; Markers = @('deeplyFrozenObjects') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-data/lib/index.js'; Markers = @('decodedCache') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js'; Markers = @('viewCache', 'nullView') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-projection-cache/lib/index.js'; Markers = @('putDetached') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-attachment-local/lib/index.js'; Markers = @('knownAlpha', 'tryReadCachedRequestImage') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-skill-filesystem/lib/index.js'; Markers = @('normalizedTarget') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js'; Markers = @('data-chat-head-spacer', 'orderMaxAnchor', 'appendedKeys', 'maxAnchorOf', 'appendPlan', 'trimHead', 'MOUNT_LIVE_TRIM_THRESHOLD', 'processActivityIncremental', 'findLastParagraphSeparator', 'settledPrefix', 'heights.has(') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js'; Markers = @('locationAgnosticUpdate', 'restructureTurns', 'scopedSeqsByTurn', 'ConversationComposerSeat', 'transientsByAttempt') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-tool/lib/client.js'; Markers = @('deriveAutoReviewDenial(call.block)!==null') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js'; Markers = @('DEFAULT_LIST_CONCURRENCY = 16', 'COLD_LOG_MEMO_MAX_BYTES') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-reference/lib/index.js'; Markers = @('listedRecordsCache', 'LISTED_CACHE_TTL_MS', 'candidateSearchCache') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-reference/lib/types/index.js'; Markers = @('listedRecordsCache', 'LISTED_CACHE_TTL_MS', 'candidateSearchCache') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-file-reference-local/lib/index.js'; Markers = @('READ_ONLY_FILE_SEARCH_TOOLS', 'hasHiddenSegment', 'toolCallNames', 'indexPath') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-search-sqlite/lib/index.js'; Markers = @('PRAGMA cache_size = -32768', 'LIST_STATES_SQL', 'hashEventsAsync', 'BATCH_DOC_TEXTS_SQL', 'BATCH_TITLE_TEXTS_SQL', 'prepareSql', 'docs_by_id_time', '/*prefilter*/') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-search-sqlite/resources/sql/schema.sql'; Markers = @('docs_by_id_time') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-search-sqlite/resources/sql/search/verify.sql'; Markers = @('/*prefilter*/') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js'; Markers = @('previousIndexRef', 'SearchResultItem=(0,react.memo)(', 'SessionNodeItem=(0,react.memo)(') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-stats/lib/index.js'; Markers = @('statsViewCache', 'STATS_VIEW_CACHE_LIMIT') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-stats/lib/types/projection.js'; Markers = @('statsViewCache', 'STATS_VIEW_CACHE_LIMIT') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js'; Markers = @('clearAttempt') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/assistant-stream.js'; Markers = @('clearAttempt') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js'; Markers = @('hasTransients', 'appendToRope', 'APPEND_LEAF_CAPACITY', 'makeSealedLeaf') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/client/contract/events.js'; Markers = @('hasTransients', 'appendToRope', 'APPEND_LEAF_CAPACITY', 'makeSealedLeaf') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-compaction-basic/lib/index.js'; Markers = @('compactionEntryStateCache', 'measureTotalTokens') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-token-meter/lib/index.js'; Markers = @('measureTotalTokens', 'priceSurfaceTotal') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-token-meter/lib/types/index.js'; Markers = @('measureTotalTokens', 'priceSurfaceTotal') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-token-meter/lib/types/route-pricing.js'; Markers = @('priceSurfaceTotal') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-store/lib/index.js'; Markers = @('nextTexts', 'nextIds') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-agent/lib/index.js'; Markers = @('typeof returned === "object" || typeof returned === "function"', 'Promise.resolve(returned).catch') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-agent/lib/types/dispatch.js'; Markers = @("typeof returned === 'object' || typeof returned === 'function'", 'Promise.resolve(returned).catch') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-tools/lib/shared-C64KO75P.js'; Markers = @('isLosslessJsonMemoized', 'verifiedJson') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-tools/lib/types/json-schema.js'; Markers = @('isLosslessJsonMemoized', 'verifiedJson') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-session-format-v3-to-v4/lib/index.js'; Markers = @('boundContext', 'sourceSet') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-api-terminal-controller/lib/index.js'; Markers = @('GRAPHEME_SEGMENTER', 'Buffer.byteLength') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-api-terminal-controller/lib/types/screen.js'; Markers = @('GRAPHEME_SEGMENTER', 'Buffer.byteLength') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-tool-fs-search/lib/index.js'; Markers = @('index < maxMatches ?', 'let low = 1;', 'const mid = low + high >>> 1;') },
  @{ Entry = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-deliverables/lib/client.js'; Markers = @('MAX_HOST_READ_ENTRIES', 'accessOrder') }
)
$totalMarkers = ($markerSpecs | ForEach-Object { $_.Markers.Count } | Measure-Object -Sum).Sum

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
  $missing = @()
  foreach ($spec in $markerSpecs) {
    $text = Read-ArchiveEntry $Archive $spec.Entry
    if ($null -eq $text) {
      $missing += "missing entry: $($spec.Entry)"
      continue
    }
    foreach ($marker in $spec.Markers) {
      if (-not $text.Contains($marker)) {
        $missing += "$($spec.Entry): $marker"
      }
    }
  }
  return @{ Ok = ($missing.Count -eq 0); Missing = $missing }
}

Write-Host '1. Preconditions'
if (-not (Test-Path $Patched)) { throw "patched archive not found: $Patched" }
if (-not (Test-Path $target)) { throw "installed app.asar not found: $target" }

$patchedCheck = Test-PatchMarkers $Patched
if (-not $patchedCheck.Ok) {
  throw "the patched archive is missing perf-patch markers: $($patchedCheck.Missing -join ', ')"
}
Write-Host "   patched archive verified (all $totalMarkers markers across $($markerSpecs.Count) entries present)"

$currentCheck = Test-PatchMarkers $target
if ($currentCheck.Ok) {
  Write-Host '   installed archive is already patched; nothing to do.'
  return
}
Write-Host '   installed archive is stock or older patch; proceeding'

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
