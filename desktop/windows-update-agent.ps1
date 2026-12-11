# Leaf unsigned Windows update helper. Embedded in the compiled desktop EXE.
# No arbitrary URLs, commands or package paths are accepted from the WebView.
param(
  [Parameter(Mandatory=$true)][ValidateSet('Check','Download','Apply','SelfTest')][string]$Mode,
  [string]$CurrentTag = '',
  [string]$Tag = '',
  [ValidateSet('portable','installed')][string]$AppMode = 'portable',
  [string]$CacheFolder = '',
  [int]$WaitPid = 0,
  [string]$Package = '',
  [string]$ExpectedSha = '',
  [string]$Target = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Native Rust IPC decodes helper stdout as UTF-8, including non-ASCII release notes and paths.
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$maxAssetSize = 104857600 # 100 MB
$maxApiSize = 2097152
function Fail([string]$message) { throw $message }
function GetVersion([string]$value) {
  if ($value -cnotmatch '\Av([0-9]+)\.([0-9]+)\.([0-9]+)(?:-lgg\.([0-9]+)(?:-windows-rc\.([0-9]+))?)?\z') { return $null }
  $parts = @()
  for ($i=1; $i -le 3; $i++) {
    $number = 0L
    if (-not [long]::TryParse([string]$matches[$i],[ref]$number)) { return $null }
    $parts += $number
  }
  $fork = 0L
  $rc = 0L
  $legacy = $matches.ContainsKey(4)
  if ($legacy -and -not [long]::TryParse([string]$matches[4],[ref]$fork)) { return $null }
  if ($matches.ContainsKey(5) -and -not [long]::TryParse([string]$matches[5],[ref]$rc)) { return $null }
  # Compare core version first. A plain tag supersedes legacy tags of the same version.
  $plain = if ($legacy) { 0L } else { 1L }
  $stable = if ($matches.ContainsKey(5)) { 0L } else { 1L }
  return @($parts + @($plain,$fork,$stable,$rc))
}
function CompareVersion($a, $b) {
  for ($i=0; $i -lt 7; $i++) {
    if ($a[$i] -gt $b[$i]) { return 1 }
    if ($a[$i] -lt $b[$i]) { return -1 }
  }
  return 0
}
function Sha256([string]$file, [long]$expectedSize = -1) {
  $stream = [IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    if ($stream.Length -gt $maxAssetSize -or ($expectedSize -ge 0 -and $stream.Length -ne $expectedSize)) { Fail 'Update file size is invalid.' }
    return (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash.ToLowerInvariant()
  } finally { $stream.Dispose() }
}
function TestCachedAsset([string]$file,[string]$hash,[long]$size) {
  try { return (Sha256 $file $size) -ceq $hash } catch { return $false }
}
function CopyPortableEntry($entry,$dest) {
  $source = $entry.Open()
  $buffer = New-Object byte[] 65536
  $total = 0L
  try {
    while (($n = $source.Read($buffer,0,$buffer.Length)) -gt 0) {
      $total += $n
      if ($total -gt $maxAssetSize -or $total -gt $entry.Length) { Fail 'Portable executable exceeds its declared size.' }
      $dest.Write($buffer,0,$n)
    }
    if ($total -ne $entry.Length) { Fail 'Portable executable size does not match the archive.' }
    $dest.Flush($true)
  } finally { $source.Dispose() }
}
function FileNameForMode([string]$mode) {
  if ($mode -eq 'installed') { return 'Leaf-Windows-10-11-x64-Setup.exe' }
  return 'Leaf-Windows-10-11-x64-Portable.zip'
}
function NewHttpClient {
  Add-Type -AssemblyName System.Net.Http
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $handler = New-Object System.Net.Http.HttpClientHandler
  $handler.AllowAutoRedirect = $true
  $handler.MaxAutomaticRedirections = 4
  $client = [System.Net.Http.HttpClient]::new($handler)
  $client.Timeout = [TimeSpan]::FromSeconds(45)
  [void]$client.DefaultRequestHeaders.UserAgent.ParseAdd('Leaf-desktop-updater/1')
  [void]$client.DefaultRequestHeaders.Accept.ParseAdd('application/vnd.github+json')
  return $client
}
function ReadBounded($response, [int]$limit) {
  $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
  $memory = New-Object System.IO.MemoryStream
  $buffer = New-Object byte[] 32768
  $deadline = New-Object System.Threading.CancellationTokenSource
  $deadline.CancelAfter(45000)
  try {
    while (($n = $stream.ReadAsync($buffer,0,$buffer.Length,$deadline.Token).GetAwaiter().GetResult()) -gt 0) {
      if ($memory.Length + $n -gt $limit) { Fail 'GitHub metadata exceeded its maximum size.' }
      $memory.Write($buffer,0,$n)
    }
    return [Text.Encoding]::UTF8.GetString($memory.ToArray())
  } finally { $deadline.Dispose(); $memory.Dispose(); $stream.Dispose() }
}
function TrustedReleases([System.Net.Http.HttpClient]$client, [string]$current, [string]$mode) {
  $currentVersion = GetVersion $current
  if ($null -eq $currentVersion) { Fail 'Current Leaf version is invalid.' }
  $uri = 'https://api.github.com/repos/lgg/leaf/releases?per_page=40'
  $response = $client.GetAsync($uri,[System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
  try {
    if (-not $response.IsSuccessStatusCode) { Fail 'GitHub Releases cannot be checked.' }
    $raw = ReadBounded $response $maxApiSize
    $releases = ConvertFrom-Json -InputObject $raw
  } finally { $response.Dispose() }
  $latest = $null
  $latestVer = $currentVersion
  $fileName = FileNameForMode $mode
  foreach ($rel in @($releases)) {
    if ($rel.draft) { continue }
    $candidate = [string]$rel.tag_name
    $version = GetVersion $candidate
    if ($null -eq $version -or (CompareVersion $version $latestVer) -le 0) { continue }
    $expectedUrl = 'https://github.com/lgg/leaf/releases/download/' + $candidate + '/' + $fileName
    $asset = @($rel.assets | Where-Object { $_.name -ceq $fileName -and $_.browser_download_url -ceq $expectedUrl })
    if ($asset.Count -ne 1) { continue }
    $entry = $asset[0]
    $digest = [string]$entry.digest
    $shaMatch = [regex]::Match($digest,'^sha256:([a-fA-F0-9]{64})$')
    if (-not $shaMatch.Success) { continue }
    if ([long]$entry.size -lt 1024 -or [long]$entry.size -gt $maxAssetSize) { continue }
    $latest = [ordered]@{
      tag = $candidate
      currentTag = $current
      notes = ([string]$rel.body).Substring(0,[Math]::Min(([string]$rel.body).Length,5000))
      releaseUrl = 'https://github.com/lgg/leaf/releases/tag/' + $candidate
      mode = $mode
      assetName = $fileName
      bytes = [long]$entry.size
      sha256 = $shaMatch.Groups[1].Value.ToLowerInvariant()
      assetUrl = $expectedUrl
    }
    $latestVer = $version
  }
  return $latest
}
function DownloadAsset([System.Net.Http.HttpClient]$client, [string]$url, [string]$output, [string]$hash, [long]$expectedSize) {
  $response = $client.GetAsync($url,[System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
  try {
    if (-not $response.IsSuccessStatusCode) { Fail 'GitHub release download failed.' }
    $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
    $file = [IO.File]::Open($output,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    $hasher = [Security.Cryptography.SHA256]::Create()
    $buf = New-Object byte[] 65536
    $total = 0L
    $downloadDeadline = New-Object System.Threading.CancellationTokenSource
    $downloadDeadline.CancelAfter(180000)
    try {
      while (($n = $stream.ReadAsync($buf,0,$buf.Length,$downloadDeadline.Token).GetAwaiter().GetResult()) -gt 0) {
        $total += $n
        if ($total -gt $maxAssetSize) { Fail 'Downloaded asset exceeded its maximum size.' }
        $file.Write($buf,0,$n)
        [void]$hasher.TransformBlock($buf,0,$n,$buf,0)
      }
      [void]$hasher.TransformFinalBlock((New-Object byte[] 0),0,0)
      $file.Flush($true)
      $digest = [BitConverter]::ToString($hasher.Hash).Replace('-','').ToLowerInvariant()
      if ($total -ne $expectedSize -or $digest -ne $hash) {
        Fail 'Downloaded file did not match GitHub SHA-256 and size.'
      }
    } finally { $downloadDeadline.Dispose(); $hasher.Dispose(); $file.Dispose(); $stream.Dispose() }
  } finally { $response.Dispose() }
}
function WaitForPortableReady($child, [string]$marker, [int]$seconds) {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while ($clock.Elapsed.TotalSeconds -lt $seconds) {
    $child.Refresh()
    if ($child.HasExited) { return $false }
    if (Test-Path -LiteralPath $marker -PathType Leaf) {
      try { if ([IO.File]::ReadAllText($marker) -ceq 'ready') { return $true } } catch [IO.IOException] {}
    }
    if ($child.WaitForExit(250)) { return $false }
  }
  return $false
}
if ($Mode -eq 'SelfTest') {
  $prev = @(GetVersion 'v1.10.2-lgg.1-windows-rc.1')
  $next = @(GetVersion 'v1.10.3-lgg.1-windows-rc.1')
  $stable = @(GetVersion 'v1.10.3-lgg.1')
  if ($prev.Count -ne 7 -or $next.Count -ne 7 -or $stable.Count -ne 7) { Fail 'Version parser returned invalid tuples.' }
  if ((CompareVersion $next $prev) -ne 1 -or (CompareVersion $stable $next) -ne 1) { Fail 'GitHub version comparison failed.' }
  $oldBroken = @(GetVersion 'v1.11.0-lgg.1-windows-rc.1')
  $replacement = @(GetVersion 'v1.11.1-lgg.1-windows-rc.1')
  if ($oldBroken.Count -ne 7 -or $replacement.Count -ne 7 -or
      (CompareVersion $replacement $oldBroken) -ne 1) {
    Fail 'Release replacement 1.11.0 to 1.11.1 version comparison failed.'
  }
  # Exercise the exact user-facing Portable upgrade from the existing
  # v1.10.5 candidate to the requested v1.11.0 release.
  $portablePrevious = @(GetVersion 'v1.10.5-lgg.1-windows-rc.1')
  $portableNext = @(GetVersion 'v1.11.0-lgg.1-windows-rc.1')
  if ($portablePrevious.Count -ne 7 -or $portableNext.Count -ne 7 -or
      (CompareVersion $portableNext $portablePrevious) -ne 1) {
    Fail 'Portable 1.10.5 -> 1.11.0 update comparison failed.'
  }
  $plainPrevious = @(GetVersion 'v1.13.8')
  $plainNext = @(GetVersion 'v1.13.9')
  $legacyPrevious = @(GetVersion 'v1.13.8-lgg.1')
  $legacySame = @(GetVersion 'v1.13.9-lgg.2')
  if ($plainPrevious.Count -ne 7 -or $plainNext.Count -ne 7 -or
      (CompareVersion $plainNext $legacyPrevious) -ne 1 -or
      (CompareVersion $plainNext $plainPrevious) -ne 1 -or
      (CompareVersion $plainNext $legacySame) -ne 1 -or
      (CompareVersion $legacyPrevious $plainNext) -ne -1 -or
      (CompareVersion $plainNext $plainNext) -ne 0) { Fail 'Plain release version comparison failed.' }
  foreach ($bad in @('1.13.9','v1.13','v1.13.9-rc.1','v1.13.9/evil','v999999999999999999999.0.0','V1.13.9',"v1.13.9`n")) {
    if ($null -ne (GetVersion $bad)) { Fail 'Invalid plain release version accepted.' }
  }
  if ($null -ne (GetVersion 'v1.10.3-lgg.1-evil/../../')) { Fail 'Untrusted version passed parser.' }
  if ($null -ne (GetVersion 'v999999999999999999999999999.0.0-lgg.1')) { Fail 'Overflowing release version passed parser.' }
  if ($null -ne (GetVersion 'v1.0.0-lgg.1-windows-rc.999999999999999999999999999')) { Fail 'Overflowing RC version passed parser.' }
  if ((FileNameForMode 'portable') -cne 'Leaf-Windows-10-11-x64-Portable.zip') { Fail 'Portable asset mismatch.' }
  if ((FileNameForMode 'installed') -cne 'Leaf-Windows-10-11-x64-Setup.exe') { Fail 'Installed asset mismatch.' }
  $readyMarker = Join-Path ([IO.Path]::GetTempPath()) ('.leaf-test-ready-' + [Guid]::NewGuid().ToString('N'))
  $liveProcess = Get-Process -Id $PID
  try {
    if (WaitForPortableReady $liveProcess $readyMarker 0) { Fail 'Missing readiness marker accepted.' }
    [IO.File]::WriteAllText($readyMarker,'ready')
    if (-not (WaitForPortableReady $liveProcess $readyMarker 1)) { Fail 'Valid readiness signal rejected.' }
  } finally { Remove-Item -LiteralPath $readyMarker -Force -ErrorAction SilentlyContinue }
  $hashFile = Join-Path ([IO.Path]::GetTempPath()) ('.leaf-test-hash-' + [Guid]::NewGuid().ToString('N'))
  try {
    [IO.File]::WriteAllBytes($hashFile,[byte[]]@(65,66,67))
    $knownHash = 'b5d4045c3f466fa91fe2cc6abe79232a1a57cdf104f7a26e716e0a1e2789df78'
    if (-not (TestCachedAsset $hashFile $knownHash 3)) { Fail 'Valid cached asset rejected.' }
    if (TestCachedAsset $hashFile $knownHash 2) { Fail 'Cached asset with invalid size accepted.' }
    if (TestCachedAsset $hashFile ('0' * 64) 3) { Fail 'Cached asset with invalid hash accepted.' }
    $maxAssetSize = 2
    if (TestCachedAsset $hashFile $knownHash 3) { Fail 'Oversized cached asset accepted.' }
  } finally { Remove-Item -LiteralPath $hashFile -Force -ErrorAction SilentlyContinue }
  if ($null -ne (GetVersion "v1.0.0-lgg.1`n")) { Fail 'Release version with trailing newline accepted.' }
  if ($null -ne (GetVersion 'V1.0.0-LGG.1')) { Fail 'Incorrectly cased release version accepted.' }
  Write-Output 'Updater self-tests passed.'
  exit 0
}
if ($Mode -eq 'Check' -or $Mode -eq 'Download') {
  if ((GetVersion $CurrentTag) -eq $null) { Fail 'Leaf update version cannot be parsed.' }
  $client = NewHttpClient
  try {
    $item = TrustedReleases $client $CurrentTag $AppMode
    if ($Mode -eq 'Check') {
      if ($null -eq $item) { Write-Output 'null' }
      else {
        # Never give a network-supplied URL or SHA as trusted command arguments
        # to the renderer. Only the authoritative native agent uses those.
        $public = @{tag=$item.tag;currentTag=$item.currentTag;notes=$item.notes;releaseUrl=$item.releaseUrl;mode=$item.mode;bytes=$item.bytes}
        Write-Output (ConvertTo-Json -InputObject $public -Compress -Depth 5)
      }
      exit 0
    }
    if ($null -eq $item -or $item.tag -cne $Tag) { Fail 'Requested release changed; check for updates again.' }
    if (-not $CacheFolder -or -not [IO.Path]::IsPathRooted($CacheFolder)) { Fail 'Invalid update cache location.' }
    [void][IO.Directory]::CreateDirectory($CacheFolder)
    $final = Join-Path $CacheFolder $item.assetName
    $temp = Join-Path $CacheFolder ('.leaf-download-' + [Guid]::NewGuid().ToString('N'))
    try {
      if (-not (TestCachedAsset $final $item.sha256 $item.bytes)) {
        DownloadAsset $client $item.assetUrl $temp $item.sha256 $item.bytes
        if (Test-Path -LiteralPath $final) { Remove-Item -LiteralPath $final -Force }
        Move-Item -LiteralPath $temp -Destination $final
      }
      if (-not (TestCachedAsset $final $item.sha256 $item.bytes)) { Fail 'Cached update hash or size mismatch.' }
      Write-Output (ConvertTo-Json -InputObject @{tag=$item.tag;mode=$item.mode;path=$final;sha256=$item.sha256;bytes=$item.bytes} -Compress)
    } finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force } }
  } finally { $client.Dispose() }
  exit 0
}
# The detached helper waits for Leaf to exit before replacing any executable.
if ($Mode -eq 'Apply') {
  if ($WaitPid -le 0 -or -not $Package -or -not $Target -or $ExpectedSha -notmatch '^[0-9a-f]{64}$') { Fail 'Invalid update handoff.' }
  $failure = Join-Path ([IO.Path]::GetDirectoryName($Package)) 'update-error.log'
  $backup = $null
  try {
    Wait-Process -Id $WaitPid -Timeout 120 -ErrorAction SilentlyContinue
    if (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) { Fail 'Leaf did not exit before updating.' }
    if (-not (Test-Path -LiteralPath $Package -PathType Leaf) -or (Sha256 $Package) -ne $ExpectedSha) { Fail 'Update package hash changed before installation.' }
    if ($AppMode -eq 'installed') {
      if ([IO.Path]::GetFileName($Package) -cne 'Leaf-Windows-10-11-x64-Setup.exe') { Fail 'Unexpected Setup filename.' }
      Start-Process -FilePath $Package | Out-Null
    } else {
      if ([IO.Path]::GetFileName($Package) -cne 'Leaf-Windows-10-11-x64-Portable.zip') { Fail 'Unexpected portable filename.' }
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $archive = [IO.Compression.ZipFile]::OpenRead($Package)
      $staged = Join-Path ([IO.Path]::GetDirectoryName($Target)) ('.leaf-update-' + [Guid]::NewGuid().ToString('N') + '.exe')
      $backup = Join-Path ([IO.Path]::GetDirectoryName($Target)) ('.leaf-backup-' + [Guid]::NewGuid().ToString('N') + '.exe')
      try {
        if ($archive.Entries.Count -ne 1 -or $archive.Entries[0].FullName -cne 'leaf-desktop.exe') { Fail 'Portable archive has unexpected contents.' }
        $entry = $archive.Entries[0]
        if ($entry.Length -lt 1024 -or $entry.Length -gt $maxAssetSize) { Fail 'Portable executable has invalid size.' }
        $dest = [IO.File]::Open($staged,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try { CopyPortableEntry $entry $dest } finally { $dest.Dispose() }
        if (-not (Test-Path -LiteralPath $Target -PathType Leaf)) { Fail 'Original portable EXE is missing.' }
        $oldHash = Sha256 $Target
        $newHash = Sha256 $staged
        [IO.File]::Replace($staged,$Target,$backup,$false)
        $marker = Join-Path ([IO.Path]::GetDirectoryName($Package)) ('.leaf-ready-' + [Guid]::NewGuid().ToString('N') + '.signal')
        $oldReady = $env:LEAF_UPDATE_READY_FILE
        $child = $null
        $allowRollback = $true
        try {
          $env:LEAF_UPDATE_READY_FILE = $marker
          $child = Start-Process -FilePath $Target -PassThru
          if (-not (WaitForPortableReady $child $marker 30)) {
            Add-Type -AssemblyName System.Windows.Forms
            $child.Refresh()
            if (-not $child.HasExited) {
              $answer = [System.Windows.Forms.MessageBox]::Show(
                "Leaf did not confirm startup. Your previous executable is preserved. Close the new Leaf window, then choose Yes to restore the previous version. Choose No to retain both versions.",
                'Leaf update recovery',[System.Windows.Forms.MessageBoxButtons]::YesNo,[System.Windows.Forms.MessageBoxIcon]::Warning)
              if ($answer -eq [System.Windows.Forms.DialogResult]::Yes) {
                [void]$child.WaitForExit(120000)
              } else { $allowRollback = $false }
            }
            Fail 'New Leaf did not confirm successful startup.'
          }
          Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
        } catch {
          # Never terminate a live editor just to roll back: it could hold new edits.
          if ($allowRollback -and ($null -eq $child -or $child.HasExited)) {
            if ((Sha256 $backup) -ne $oldHash -or (Sha256 $Target) -ne $newHash) { Fail 'Update files changed; automatic rollback was blocked.' }
            $failedUpdate = Join-Path ([IO.Path]::GetDirectoryName($Target)) ('.leaf-failed-update-' + [Guid]::NewGuid().ToString('N') + '.exe')
            [IO.File]::Replace($backup,$Target,$failedUpdate,$false)
            if ($null -eq $oldReady) { Remove-Item Env:LEAF_UPDATE_READY_FILE -ErrorAction SilentlyContinue }
            else { $env:LEAF_UPDATE_READY_FILE = $oldReady }
            Start-Process -FilePath $Target | Out-Null
          }
          throw
        } finally {
          if ($null -eq $oldReady) { Remove-Item Env:LEAF_UPDATE_READY_FILE -ErrorAction SilentlyContinue }
          else { $env:LEAF_UPDATE_READY_FILE = $oldReady }
          if (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue }
          if ($null -ne $child) { $child.Dispose() }
        }
      } finally {
        $archive.Dispose()
        if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue }
        # A live process without a readiness signal leaves the previous executable intact.
      }
    }
    if (Test-Path -LiteralPath $failure) { Remove-Item -LiteralPath $failure -Force -ErrorAction SilentlyContinue }
  } catch {
    # Local error log only: do not publish user paths or file contents.
    [IO.File]::WriteAllText($failure,'Update failed. Leaf files were not intentionally erased. Please retry via GitHub Releases.')
    try {
      Add-Type -AssemblyName System.Windows.Forms
      $message = 'Leaf update could not finish. Open GitHub Releases to retry.'
      if ($backup -and (Test-Path -LiteralPath $backup -PathType Leaf)) {
        $message += "`r`n`r`nYour previous executable is preserved at: $backup`r`nClose Leaf before restoring or opening it."
      }
      [void][System.Windows.Forms.MessageBox]::Show($message,'Leaf update recovery',[System.Windows.Forms.MessageBoxButtons]::OK,[System.Windows.Forms.MessageBoxIcon]::Warning)
    } catch {}
    exit 1
  }
  exit 0
}
