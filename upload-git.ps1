# Uploads this folder to your Git server. Keys, passwords and family data stay on this PC.
#
#   First time:  powershell -ExecutionPolicy Bypass -File .\upload-git.ps1 -Repo https://github.com/yourname/cousinverse.git
#   Later:       powershell -ExecutionPolicy Bypass -File .\upload-git.ps1 -Message "What changed"
param([string]$Repo, [string]$Message = "Update $(Get-Date -Format 'dd/MM/yyyy HH:mm')")
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Git-Run {
  $ErrorActionPreference = 'Continue' # Git writes progress where PowerShell expects errors.
  & git.exe @args 2>&1 | ForEach-Object { "$_" }
}
function Need($_what) { if ($LASTEXITCODE -ne 0) { throw $_what } }

if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) { throw 'Install Git from https://git-scm.com, then open a new PowerShell window.' }
if (-not (Test-Path '.gitignore')) { throw '.gitignore is missing. Without it, private keys could be uploaded.' }

if (-not (Test-Path '.git')) {
  Git-Run init --quiet
  Need 'Git could not start in this folder.'
  Git-Run symbolic-ref HEAD refs/heads/main
}
Git-Run config core.longpaths true
Git-Run config core.autocrlf false

$_remote = Git-Run remote
if ($Repo) {
  if ($_remote -contains 'origin') { Git-Run remote set-url origin $Repo } else { Git-Run remote add origin $Repo }
  Need 'That repository address was not accepted.'
} elseif ($_remote -notcontains 'origin') {
  throw 'Give your repository address the first time:  -Repo https://github.com/yourname/cousinverse.git'
}
if (-not (Git-Run config user.name)) { Git-Run config user.name (Read-Host 'Your name, shown on each upload') }
if (-not (Git-Run config user.email)) { Git-Run config user.email (Read-Host 'Your email, shown on each upload') }

Git-Run add --all
Need 'Git could not read the files.'

# Last check before anything leaves this PC: no key files, and no private keys inside other files.
$_files = @(Git-Run -c core.quotepath=off ls-files)
$_bad = @($_files | Where-Object { $_ -match '(^|/)(keys|data|node_modules)/|\.(jks|p8|pem|env|db|apk)$|service-account.*\.json$|adminsdk.*\.json$|(^|/)config\.json$' })
$_bad += @(Git-Run grep --cached -lE -e '-----BEGIN [A-Z ]*PRIVATE KEY-----')
$_bad = @($_bad | Where-Object { $_ } | Sort-Object -Unique)
if ($_bad) {
  Git-Run reset --quiet
  throw "Stopped. Nothing was uploaded, because these files look private:`n - $($_bad -join "`n - ")"
}

Git-Run diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
  Git-Run commit --quiet -m $Message
  Need 'Git could not save the changes.'
}
Write-Host "Uploading $($_files.Count) files..."
Git-Run push -u origin HEAD:main
if ($LASTEXITCODE -ne 0) {
  throw 'The upload was refused; the reason is above. If it says "fetch first", the repository already has other files in it: use a new, empty repository. If it is about sign-in, sign in when the window opens and run this again.'
}
Write-Host 'Done. Your code is uploaded.' -ForegroundColor Green
