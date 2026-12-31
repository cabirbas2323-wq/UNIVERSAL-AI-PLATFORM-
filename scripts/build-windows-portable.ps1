param(
  [Parameter(Mandatory = $true)][string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$NodeVersion = '24.24.0'
$NodeArchive = "node-v$NodeVersion-win-x64.zip"
$NodeSha256 = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ($env:OS -ne 'Windows_NT') { throw 'Windows x64 runner required; refusing to create a cross-platform lookalike.' }
if ([Environment]::Is64BitOperatingSystem -ne $true) { throw 'Windows x64 required.' }
$Out = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $Out) { throw 'Output directory already exists; refusing overwrite.' }
$Parent = Split-Path -Parent $Out
New-Item -ItemType Directory -Path $Parent -Force | Out-Null
$Scratch = Join-Path $env:RUNNER_TEMP ("uap-portable-" + [guid]::NewGuid().ToString('N'))
$OutputCreated = $false
New-Item -ItemType Directory -Path $Scratch | Out-Null
try {
  $ArchivePath = Join-Path $Scratch $NodeArchive
  $Preview = Join-Path $Scratch 'verified-preview'
  $RuntimeExtract = Join-Path $Scratch 'node-runtime'
  $Uri = "https://nodejs.org/dist/v$NodeVersion/$NodeArchive"
  Invoke-WebRequest -Uri $Uri -OutFile $ArchivePath
  $ActualSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $ArchivePath).Hash.ToLowerInvariant()
  if ($ActualSha256 -cne $NodeSha256) { throw 'Official Node archive SHA-256 did not match the pinned value.' }

  $SystemNode = Get-Command node.exe -ErrorAction Stop
  if ((& $SystemNode.Source --version) -notmatch '^v24\.') { throw 'Build runner must provide Node 24 for the staging verifier.' }
  & $SystemNode.Source (Join-Path $Repo 'scripts/stage-local-preview.mjs') --output $Preview
  if ($LASTEXITCODE -ne 0) { throw 'Fresh local preview staging failed.' }
  Expand-Archive -LiteralPath $ArchivePath -DestinationPath $RuntimeExtract
  $RuntimeSource = Join-Path $RuntimeExtract "node-v$NodeVersion-win-x64"
  $Runtime = Join-Path $Out 'runtime'
  $App = Join-Path $Out 'app'
  New-Item -ItemType Directory -Path $Out | Out-Null
  $OutputCreated = $true
  New-Item -ItemType Directory -Path $Runtime | Out-Null
  Copy-Item -LiteralPath (Join-Path $RuntimeSource 'node.exe') -Destination (Join-Path $Runtime 'node.exe')
  Copy-Item -LiteralPath (Join-Path $RuntimeSource 'LICENSE') -Destination (Join-Path $Runtime 'NODE-LICENSE.txt')
  Copy-Item -LiteralPath $Preview -Destination $App -Recurse
  Copy-Item -LiteralPath (Join-Path $Repo 'package-lock.json') -Destination (Join-Path $App 'package-lock.json')
  Copy-Item -LiteralPath (Join-Path $Repo 'packaging/windows-portable/Start-UAP-Portable.cmd') -Destination (Join-Path $Out 'Start-UAP-Portable.cmd')
  @'
Universal AI Platform · Windows x64 taşınabilir yerel sürüm

1. Bu ZIP'i normal bir kullanıcı klasörüne çıkarın.
2. Start-UAP-Portable.cmd dosyasına çift tıklayın.
3. Geçici demo veya profil seçeneğini izleyin. Yeni kalıcı profil yalnız açık onayla hazırlanır.
4. İsterseniz başlatma öncesi varsayılan tarayıcıyı açmayı seçin.

Başlatıcı terminali açık tutar ve yerel adresi (127.0.0.1) orada gösterir.
Tarayıcıda Ayarlar > Bağlantı bölümünde Yerel Bearer modunu seçip yalnız bu
terminalde gösterilen tokenı yerel parola alanına girin; tokenı URL'ye,
başlatıcı argümanına veya başka bir yere kopyalamayın/paylaşmayın. Geçici
demo tokenı yalnız o çalıştırma içindir. Kalıcı profil tokenı ilk kurulumda
terminalde bir kez gösterilir; güvenli yerel parola kasasına kaydedin.
Sunucuyu durdurmak için başlatıcı terminalinde Ctrl+C kullanın.

Node.js uygulamayla gelir; Node, Bun veya yönetici kurulumu gerekmez. Uygulama yalnız loopback arayüzünü açar. PORTABLE-MANIFEST.json paket dosyalarının SHA-256 değerlerini listeler; yayıncı imzası değildir.
Ana ekran, Odalar, Ayarlar ve Mesajlaşma aynı sekmede gezinir; etkin oda/davet/taslak varken ayrılma onay ister. Bağımsız dosya, grup oturumu ve cihaz akışları açıkça ayrı sekmede açılabilir. Ayrıntılar app/docs/UI_NAVIGATION_TR.md içindedir.
'@ | Set-Content -LiteralPath (Join-Path $Out 'README-PORTABLE-TR.txt') -Encoding utf8

  $env:PATH = "$Runtime;$env:PATH"
  $env:NPM_CONFIG_REGISTRY = 'https://registry.npmjs.org/'
  $env:NPM_CONFIG_USERCONFIG = Join-Path $Scratch 'empty.npmrc'
  Set-Content -LiteralPath $env:NPM_CONFIG_USERCONFIG -Value '' -Encoding utf8
  Push-Location $App
  try {
    $BundledVersion = & (Join-Path $Runtime 'node.exe') --version
    if ($LASTEXITCODE -ne 0) { throw 'Bundled Node runtime did not execute.' }
    if ($BundledVersion -cne "v$NodeVersion") { throw "Unexpected bundled Node version: $BundledVersion" }
    Write-Output "BUNDLED_NODE_VERSION=$BundledVersion"
    & (Join-Path $RuntimeSource 'npm.cmd') ci --omit=dev --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Locked production dependency install failed.' }
    foreach ($Forbidden in @('typescript', 'tsx', '@types')) {
      if (Test-Path -LiteralPath (Join-Path $App "node_modules/$Forbidden")) { throw "Build-only dependency leaked into portable app: $Forbidden" }
    }
    $LicenseRows = @()
    Get-ChildItem -LiteralPath (Join-Path $App 'node_modules') -Filter 'package.json' -File -Recurse | Sort-Object FullName | ForEach-Object {
      $Package = Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json
      if (-not $Package.name -or -not $Package.version -or -not $Package.license) { throw "Missing package/license metadata: $($_.FullName)" }
      $PackageDir = Split-Path -Parent $_.FullName
      if (-not (Get-ChildItem -LiteralPath $PackageDir -File | Where-Object { $_.Name -match '^(LICENSE|LICENCE|COPYING)(\.|$)' })) {
        throw "Missing third-party license text: $($Package.name)"
      }
      $LicenseValue = if ($Package.license -is [string]) { $Package.license } else { $Package.license | ConvertTo-Json -Compress -Depth 4 }
      $LicenseRows += "$($Package.name)@$($Package.version)`t$LicenseValue"
    }
    if ($LicenseRows.Count -lt 1) { throw 'No production dependency license metadata was found.' }
    $Notice = @('Production dependency license inventory; each original license text remains beside its package in node_modules.', '') + $LicenseRows
    [IO.File]::WriteAllLines((Join-Path $App 'THIRD-PARTY-LICENSES.txt'), $Notice, [Text.UTF8Encoding]::new($false))
    & (Join-Path $Runtime 'node.exe') scripts/launch-local.mjs --check --temporary-owner
    if ($LASTEXITCODE -ne 0) { throw 'Portable runtime dependency preflight failed.' }
  } finally { Pop-Location }

  $ReparseEntries = Get-ChildItem -LiteralPath $Out -Force -Recurse | Where-Object {
    ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0
  }
  if ($ReparseEntries) { throw 'Portable output contains a reparse point; do not archive platform-linked dependencies.' }
  $Rows = @()
  Get-ChildItem -LiteralPath $Out -File -Force -Recurse | Sort-Object FullName | ForEach-Object {
    $Relative = [IO.Path]::GetRelativePath($Out, $_.FullName).Replace('\', '/')
    if ($Relative -ne 'PORTABLE-MANIFEST.json') {
      $Rows += [ordered]@{ path = $Relative; bytes = $_.Length; sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant() }
    }
  }
  $Manifest = [ordered]@{
    format = 'uap-portable-windows-x64'; schemaVersion = 1
    runtime = [ordered]@{ name = 'Node.js'; version = "v$NodeVersion"; archive = $NodeArchive; archiveSha256 = $NodeSha256 }
    dependencyPolicy = 'npm-ci-omit-dev-ignore-scripts-from-committed-package-lock'
    files = $Rows
  }
  $ManifestPath = Join-Path $Out 'PORTABLE-MANIFEST.json'
  $ManifestJson = $Manifest | ConvertTo-Json -Depth 6
  [IO.File]::WriteAllText($ManifestPath, $ManifestJson + "`n", [Text.UTF8Encoding]::new($false))
  foreach ($Record in $Rows) {
    $File = Join-Path $Out ($Record.path.Replace('/', [IO.Path]::DirectorySeparatorChar))
    if ((Get-Item -LiteralPath $File).Length -ne $Record.bytes -or
      (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash.ToLowerInvariant() -cne $Record.sha256) {
      throw "Portable file changed after manifest creation: $($Record.path)"
    }
  }
  $ZipPath = "$Out.zip"
  if (Test-Path -LiteralPath $ZipPath) { throw 'Archive path already exists; refusing overwrite.' }
  Compress-Archive -Path (Join-Path $Out '*') -DestinationPath $ZipPath
  $ZipCheck = Join-Path $Scratch 'zip-check'
  Expand-Archive -LiteralPath $ZipPath -DestinationPath $ZipCheck
  foreach ($Record in $Rows) {
    $File = Join-Path $ZipCheck ($Record.path.Replace('/', [IO.Path]::DirectorySeparatorChar))
    if (-not (Test-Path -LiteralPath $File -PathType Leaf) -or
      (Get-Item -LiteralPath $File).Length -ne $Record.bytes -or
      (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash.ToLowerInvariant() -cne $Record.sha256) {
      throw "Portable ZIP is missing or changed a manifest file: $($Record.path)"
    }
  }
  $ZipSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $ZipPath).Hash.ToLowerInvariant()
  Write-Output "PORTABLE_ZIP=$ZipPath"
  Write-Output "PORTABLE_ZIP_SHA256=$ZipSha256"
  Write-Output "PORTABLE_NODE_SHA256=$NodeSha256"
  Write-Output "PORTABLE_FILES=$($Rows.Count)"
} catch {
  if ($OutputCreated -and (Test-Path -LiteralPath $Out)) { Remove-Item -LiteralPath $Out -Recurse -Force }
  throw
} finally {
  if (Test-Path -LiteralPath $Scratch) { Remove-Item -LiteralPath $Scratch -Recurse -Force }
}
