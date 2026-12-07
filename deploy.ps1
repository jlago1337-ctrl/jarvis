<#
.SYNOPSIS
  Deploys the J.A.R.V.I.S. site to GitHub Pages.

.DESCRIPTION
  Polls the GitHub device-flow authorisation, creates the repository if needed,
  pushes the working tree, enables Pages (workflow build) and prints the live URL.

.PARAMETER DeviceJson
  Path to the JSON produced by the device-code request.

.PARAMETER RepoName
  Repository name to create (defaults to "jarvis").

.EXAMPLE
  ./deploy.ps1 -DeviceJson "$env:TEMP\gh_device.json"
#>
param(
  [string]$DeviceJson = "$env:TEMP\opencode\gh_device.json",
  [string]$RepoName   = "jarvis",
  [int]   $TimeoutMin = 15
)

$ErrorActionPreference = 'Stop'
$Root    = Split-Path -Parent $MyInvocation.MyCommand.Path
$TokenFile = Join-Path $env:TEMP 'opencode\gh_token.txt'
$ClientId = '0120e057bd645470c1ed'
$Api      = 'https://api.github.com'
$UA       = 'jarvis-deploy'

function Write-Step($m) { Write-Host "==> $m" -ForegroundColor Cyan }
function Write-Ok($m)   { Write-Host "    $m" -ForegroundColor Green }
function Write-Warn2($m){ Write-Host "    $m" -ForegroundColor Yellow }

if (-not (Test-Path $DeviceJson)) { throw "Device JSON not found: $DeviceJson" }
$dev = Get-Content $DeviceJson -Raw | ConvertFrom-Json

# ---------------------------------------------------------------- authorisation
Write-Step "Authorising with GitHub"
$token = $null
$deadline = (Get-Date).AddMinutes($TimeoutMin)
$poll = [int]$dev.interval
if ($poll -lt 5) { $poll = 5 }

while ((Get-Date) -lt $deadline) {
  if (Test-Path $TokenFile) {
    $token = (Get-Content $TokenFile -Raw).Trim()
    if ($token) { break }
  }
  try {
    $body = @{
      client_id   = $ClientId
      device_code = $dev.device_code
      grant_type  = 'urn:ietf:params:oauth:grant-type:device_code'
    }
    $r = Invoke-RestMethod -Method Post -Uri "$Api/login/oauth/access_token" `
         -Body $body -Headers @{ Accept = 'application/json' } -TimeoutSec 20
    if ($r.access_token) { $token = $r.access_token; break }
    if ($r.error -eq 'expired_token') { throw 'Device code expired - request a new one.' }
    if ($r.error -eq 'access_denied')  { throw 'Authorisation was denied.' }
  } catch {
    if ($_.Exception.Message -match 'expired|denied') { throw }
  }
  Start-Sleep -Seconds $poll
}

if (-not $token) { throw "Timed out after $TimeoutMin minute(s) waiting for GitHub authorisation." }
Set-Content $TokenFile $token -Encoding UTF8
Write-Ok "authorised"

$hdr = @{ Authorization = "Bearer $token"; 'User-Agent' = $UA; Accept = 'application/vnd.github+json' }
$jsonHdr = $hdr.Clone(); $jsonHdr['Content-Type'] = 'application/json'
function JsonBody($o) { return ($o | ConvertTo-Json -Depth 6 -Compress) }

# ---------------------------------------------------------------- identity
$me = Invoke-RestMethod -Uri "$Api/user" -Headers $hdr -TimeoutSec 20
Write-Ok "signed in as $($me.login)"

# ---------------------------------------------------------------- repo
$repoName = $RepoName
$repo = $null
foreach ($n in @($RepoName, "$RepoName-assistant", "$RepoName-ai", "$RepoName-jarvis")) {
  try {
    $repo = Invoke-RestMethod -Uri "$Api/repos/$($me.login)/$n" -Headers $hdr -TimeoutSec 20
    $repoName = $n; break
  } catch {
    try {
      $repo = Invoke-RestMethod -Method Post -Uri "$Api/user/repos" -Headers $jsonHdr -TimeoutSec 25 -Body (JsonBody @{
        name        = $n
        description = 'A talk-to JARVIS assistant - voice in, voice out, Iron Man HUD.'
        private     = $false
        auto_init   = $false
        has_issues  = $true
      })
      $repoName = $n; break
    } catch { }
  }
}
if (-not $repo) { throw "Could not create or find a repository named '$RepoName'." }
Write-Ok "repository: https://github.com/$($me.login)/$repoName"

# ---------------------------------------------------------------- push
Write-Step "Pushing working tree"
$dir = $Root
git -C $dir rev-parse --is-inside-work-tree *> $null
if ($LASTEXITCODE -ne 0) { git -C $dir init -q; git -C $dir symbolic-ref HEAD refs/heads/main }

git -C $dir add -A
$dirty = git -C $dir status --porcelain
if ($dirty) {
  git -C $dir -c user.name="J.A.R.V.I.S. Deploy" -c user.email="jarvis@localhost" commit -q -m "Deploy update"
  Write-Ok "committed local changes"
}

$remote = "https://github.com/$($me.login)/$repoName.git"
git -C $dir remote remove origin *> $null
git -C $dir remote add origin $remote

$basic = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("x-access-token:$token"))
git -C $dir -c "http.https://github.com/.extraheader=Authorization: Basic $basic" push -u origin main 2>&1 | ForEach-Object {
  if ($_ -match 'Everything up-to-date|new branch|-> main|fatal|error') { Write-Ok "$_" }
}
if ($LASTEXITCODE -ne 0) { throw "git push failed." }

# persist the credential so future pushes need no token on the command line
try {
  "protocol=https`nhost=github.com`nusername=$($me.login)`npassword=$token`n`n" |
    git -C $dir credential approve
  Write-Ok "credential cached for future pushes"
} catch { }

# ---------------------------------------------------------------- pages
Write-Step "Enabling GitHub Pages"
try {
  Invoke-RestMethod -Method Post -Uri "$Api/repos/$($me.login)/$repoName/pages" `
    -Headers $jsonHdr -TimeoutSec 25 -Body (JsonBody @{ build_type = 'workflow' }) | Out-Null
  Write-Ok "pages enabled (workflow build)"
} catch {
  try {
    $p = Invoke-RestMethod -Uri "$Api/repos/$($me.login)/$repoName/pages" -Headers $hdr -TimeoutSec 20
    Write-Ok "pages already enabled: $($p.html_url)"
  } catch { Write-Warn2 "could not enable pages automatically - enable it in repo Settings > Pages" }
}

# kick a build
try {
  Invoke-RestMethod -Method Post -Uri "$Api/repos/$($me.login)/$repoName/actions/workflows/pages.yml/dispatches" `
    -Headers $jsonHdr -TimeoutSec 20 -Body (JsonBody @{ ref = 'main' }) | Out-Null
  Write-Ok "workflow dispatched"
} catch { Write-Warn2 "workflow dispatch failed - it will run on the next push" }

# ---------------------------------------------------------------- report
$site = "https://$($me.login).github.io/$repoName/"
Write-Host ""
Write-Host "  LIVE URL:  $site" -ForegroundColor Green
Write-Host "  REPO:      https://github.com/$($me.login)/$repoName" -ForegroundColor Green
Write-Host "  (first build takes 1-3 minutes)" -ForegroundColor DarkGray
Write-Host ""
