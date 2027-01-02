param(
  [Parameter(Mandatory = $true)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or [Environment]::Is64BitOperatingSystem -ne $true) { throw 'Native Windows x64 build runner required.' }
$Dotnet = Get-Command dotnet.exe -ErrorAction Stop
$Info = & $Dotnet.Source --list-sdks
if ($LASTEXITCODE -ne 0 -or -not ($Info | Where-Object { $_ -match '^10\.' })) { throw '.NET 10 SDK is required for the Windows WebView2 host.' }
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$Out = [IO.Path]::GetFullPath($OutputDirectory)
$Publish = Join-Path $env:TEMP ('uap-webview2-publish-' + [guid]::NewGuid().ToString('N'))
$Zip = "$Out.zip"
if ((Test-Path -LiteralPath $Out) -or (Test-Path -LiteralPath $Zip)) { throw 'Output path already exists; choose a new clean path.' }
$Created = $false
try {
  & (Join-Path $Repo 'scripts/build-windows-portable.ps1') -OutputDirectory $Out
  if (-not $?) { throw 'Existing locked UAP portable package build failed.' }
  $Created = $true
  $Project = Join-Path $PSScriptRoot 'UapDesktopHost.csproj'
  & $Dotnet.Source restore $Project --configfile (Join-Path $PSScriptRoot 'NuGet.Config') -r win-x64 -p:SelfContained=true
  if (-not $?) { throw 'Restore from the configured official NuGet.org source failed.' }
  & $Dotnet.Source publish $Project -c Release -r win-x64 --no-restore --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o $Publish
  if (-not $?) { throw 'WebView2 host publish failed.' }
  $Exe = Join-Path $Publish 'UAP.DesktopHost.exe'
  if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { throw 'Published Windows host executable is missing.' }
  $Desktop = Join-Path $Out 'desktop'
  New-Item -ItemType Directory -Path $Desktop | Out-Null
  Get-ChildItem -LiteralPath $Publish -File | Where-Object { $_.Extension -ne '.pdb' } | Copy-Item -Destination $Desktop
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'README-DESKTOP-TR.txt') -Destination (Join-Path $Out 'README-DESKTOP-TR.txt')
  if (Test-Path -LiteralPath $Zip) { Remove-Item -LiteralPath $Zip -Force }

  $Rows = @()
  Get-ChildItem -LiteralPath $Out -File -Force -Recurse | Sort-Object FullName | ForEach-Object {
    $Relative = [IO.Path]::GetRelativePath($Out, $_.FullName).Replace('\', '/')
    if ($Relative -ne 'PORTABLE-MANIFEST.json') {
      $Rows += [ordered]@{ path = $Relative; bytes = $_.Length; sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant() }
    }
  }
  $Manifest = [ordered]@{
    format = 'uap-desktop-windows-x64'; schemaVersion = 1
    shell = [ordered]@{ name = 'UAP WebView2 host'; runtime = '.NET 10 self-contained'; webview2Package = 'Microsoft.Web.WebView2 1.0.4443.33'; webview2Runtime = 'Microsoft Edge WebView2 Evergreen installed on host' }
    appRuntime = [ordered]@{ name = 'Node.js'; version = 'v24.24.0'; archive = 'node-v24.24.0-win-x64.zip'; archiveSha256 = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' }
    files = $Rows
  }
  [IO.File]::WriteAllText((Join-Path $Out 'PORTABLE-MANIFEST.json'), ($Manifest | ConvertTo-Json -Depth 6) + "`n", [Text.UTF8Encoding]::new($false))
  foreach ($Record in $Rows) {
    $File = Join-Path $Out ($Record.path.Replace('/', [IO.Path]::DirectorySeparatorChar))
    if ((Get-Item -LiteralPath $File).Length -ne $Record.bytes -or (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash.ToLowerInvariant() -cne $Record.sha256) { throw "Manifest verification failed: $($Record.path)" }
  }
  Compress-Archive -Path (Join-Path $Out '*') -DestinationPath $Zip
  $Extracted = Join-Path $Publish 'zip-check'
  Expand-Archive -LiteralPath $Zip -DestinationPath $Extracted
  foreach ($Record in $Rows) {
    $File = Join-Path $Extracted ($Record.path.Replace('/', [IO.Path]::DirectorySeparatorChar))
    if (-not (Test-Path -LiteralPath $File -PathType Leaf) -or (Get-Item -LiteralPath $File).Length -ne $Record.bytes -or (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash.ToLowerInvariant() -cne $Record.sha256) { throw "Clean ZIP extraction verification failed: $($Record.path)" }
  }
  Write-Output "WINDOWS_DESKTOP_ZIP=$Zip"
  Write-Output "WINDOWS_DESKTOP_ZIP_SHA256=$((Get-FileHash -Algorithm SHA256 -LiteralPath $Zip).Hash.ToLowerInvariant())"
  Write-Output "WINDOWS_DESKTOP_FILES=$($Rows.Count)"
} catch {
  if ($Created) {
    if (Test-Path -LiteralPath $Out) { Remove-Item -LiteralPath $Out -Recurse -Force }
    if (Test-Path -LiteralPath $Zip) { Remove-Item -LiteralPath $Zip -Force }
  }
  throw
} finally { if (Test-Path -LiteralPath $Publish) { Remove-Item -LiteralPath $Publish -Recurse -Force } }
