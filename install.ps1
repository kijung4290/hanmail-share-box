param(
  [string]$Repo = "kijung4290/hanmail-share-box",
  [string]$InstallDir = "$env:LOCALAPPDATA\HanmailShareBox"
)

$ErrorActionPreference = "Stop"

Write-Host "=== 일잘랩 공문우체국 설치/업데이트 ($Repo) ===" -ForegroundColor Cyan

# 1. Node.js 확인
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js가 설치되어 있지 않습니다. https://nodejs.org 에서 LTS 버전을 먼저 설치해 주세요." -ForegroundColor Red
  exit 1
}
Write-Host "Node.js 버전: $(node -v)"

# 2. 최신 GitHub Release 조회
$release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{
  "Accept" = "application/vnd.github+json"
  "User-Agent" = "hanmail-share-box-installer"
}
$zipAsset = $release.assets | Where-Object { $_.name -like "hanmail-share-box-v*.zip" } | Select-Object -First 1
$metaAsset = $release.assets | Where-Object { $_.name -eq "version.json" } | Select-Object -First 1

if (-not $zipAsset) {
  throw "최신 릴리스($($release.tag_name))에 ZIP 설치 파일이 없습니다."
}

$tmpDir = Join-Path $env:TEMP ("hanmail-share-install-" + [guid]::NewGuid().ToString("N"))
$zipPath = Join-Path $tmpDir $zipAsset.name
$extractDir = Join-Path $tmpDir "extracted"
New-Item -ItemType Directory -Path $extractDir -Force | Out-Null

try {
  Write-Host "다운로드 중: $($zipAsset.name) ..."
  Invoke-WebRequest -Uri $zipAsset.browser_download_url -OutFile $zipPath -UseBasicParsing

  # 3. SHA-256 무결성 검증
  if ($metaAsset) {
    $meta = Invoke-RestMethod -Uri $metaAsset.browser_download_url -UseBasicParsing
    if ($meta.sha256) {
      $actual = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLower()
      if ($actual -ne $meta.sha256.ToLower()) {
        throw "파일 무결성(SHA-256) 검증에 실패했습니다."
      }
      Write-Host "SHA-256 무결성 확인 완료."
    }
  }

  # 4. 압축 해제 및 기존 data/ 보존 설치
  Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

  Get-ChildItem -Path $extractDir -Force | ForEach-Object {
    if ($_.Name -in @("data", ".env")) { return }
    $dest = Join-Path $InstallDir $_.Name
    if (Test-Path -LiteralPath $dest) {
      Remove-Item -LiteralPath $dest -Recurse -Force
    }
    Copy-Item -LiteralPath $_.FullName -Destination $dest -Recurse -Force
  }

  # 5. 의존성 설치
  Write-Host "패키지 설치 중 (npm ci --omit=dev)..."
  Push-Location $InstallDir
  npm ci --omit=dev --no-audit --no-fund
  Pop-Location

  # 6. 바탕 화면 바로가기 + Windows 시작프로그램(자동 실행) 등록
  $shell = New-Object -ComObject WScript.Shell
  $shortcutPath = Join-Path ([Environment]::GetFolderPath("Desktop")) "일잘랩 공문우체국.lnk"
  $shortcut = $shell.CreateShortcut($shortcutPath)
  $shortcut.TargetPath = Join-Path $InstallDir "실행.cmd"
  $shortcut.WorkingDirectory = $InstallDir
  $shortcut.Description = "일잘랩 공문우체국 로컬 서버"
  $shortcut.Save()

  $startupDir = [Environment]::GetFolderPath("Startup")
  $startupLnk = Join-Path $startupDir "일잘랩 공문우체국 자동시작.lnk"
  $startup = $shell.CreateShortcut($startupLnk)
  $startup.TargetPath = "wscript.exe"
  $startup.Arguments = "`"" + (Join-Path $InstallDir "자동시작_숨김.vbs") + "`""
  $startup.WorkingDirectory = $InstallDir
  $startup.Description = "컴퓨터 로그인 시 일잘랩 공문우체국과 Tailscale을 자동 실행"
  $startup.Save()

  # 7. Tailscale 설치 확인
  if (Get-Command tailscale -ErrorAction SilentlyContinue) {
    Write-Host "Tailscale 확인됨 — 실행 시 자동으로 외부 공유 링크(8443)를 연결합니다." -ForegroundColor Cyan
  } else {
    Write-Host "안내: Tailscale이 설치되어 있지 않습니다. https://tailscale.com/download 에서 설치·로그인하면 외부 링크가 자동 연결됩니다." -ForegroundColor Yellow
  }

  Write-Host ""
  Write-Host "설치/업데이트가 끝났습니다! ($($release.tag_name))" -ForegroundColor Green
  Write-Host "설치 위치: $InstallDir"
  Write-Host "바탕 화면의 [일잘랩 공문우체국] 바로가기로 실행할 수 있고, 다음 로그인부터 자동 시작됩니다."
  Write-Host "지금 바로 시작하려면 바탕 화면 바로가기를 더블클릭하세요."
} finally {
  if (Test-Path -LiteralPath $tmpDir) {
    Remove-Item -LiteralPath $tmpDir -Recurse -Force
  }
}
