$ErrorActionPreference = 'Stop'

$Repo = if ($env:AGY_PET_REPO) { $env:AGY_PET_REPO } else { 'devilzhang0/agy-pet' }
$Version = if ($env:AGY_PET_VERSION) { $env:AGY_PET_VERSION } else { 'latest' }
$PluginDir = Join-Path $HOME '.gemini\config\plugins\agy-pet'
$Archive = 'agy-pet-win32-x64.zip'

$Url = if ($Version -eq 'latest') {
  "https://github.com/$Repo/releases/latest/download/$Archive"
} else {
  "https://github.com/$Repo/releases/download/$Version/$Archive"
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-pet-install-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
  $ZipPath = Join-Path $TempDir $Archive
  Write-Host "Downloading $Archive from $Repo ($Version)..."
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri $Url -OutFile $ZipPath -UseBasicParsing

  $GracefulViaDaemon = $false
  try {
    Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:19820/api/window' `
      -ContentType 'application/json' -Body '{"action":"hide"}' -TimeoutSec 3 | Out-Null
    Start-Sleep -Milliseconds 300
    $GracefulViaDaemon = $true
  } catch {
    $GracefulViaDaemon = $false
  }

  $InstalledExe = Join-Path $PluginDir 'bin\agy-pet-desktop.exe'
  if (-not $GracefulViaDaemon -and (Test-Path $InstalledExe)) {
    try {
      Start-Process -FilePath $InstalledExe -ArgumentList '--close-existing' -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue
      Start-Sleep -Milliseconds 500
    } catch {
      # Fall through to taskkill below if older binary does not support --close-existing
    }
  }
  & taskkill.exe /F /IM agy-pet-desktop.exe 2>$null | Out-Null

  New-Item -ItemType Directory -Path $PluginDir -Force | Out-Null
  Expand-Archive -Path $ZipPath -DestinationPath $PluginDir -Force

  Write-Host "Installed Antigravity Desktop Pet to: $PluginDir"
  Write-Host "Restart Antigravity (or refresh MCP servers) to wake up your desktop pet!"
} finally {
  Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
