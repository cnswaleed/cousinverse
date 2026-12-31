# Puts The Cousinverse on this Windows server: voice, chat, photos, admin website, invite page and https.
# Run in PowerShell as Administrator, again after every change or update:
#
#   powershell -ExecutionPolicy Bypass -File .\install-server.ps1 -Domain cousins.yourdomain.com
#
# https is chosen by itself: IIS when IIS already uses the web ports, otherwise Caddy.
# To leave IIS alone, use a port of your own with a free DuckDNS name:
#
#   ... -File .\install-server.ps1 -Domain yourname.duckdns.org -HttpsPort 8443
#Requires -RunAsAdministrator
param(
  [string]$Domain,
  [ValidateSet('Auto', 'Caddy', 'IIS')][string]$Https = 'Auto',
  [int]$HttpsPort,
  [switch]$NewDuckDnsToken,
  [string]$AppleKeyId, [string]$AppleTeamId, [string]$TestFlight
)
$ErrorActionPreference = 'Stop'
$_root = $PSScriptRoot
$_task = 'CousinverseServer'
$_caddyTask = 'CousinverseCaddy'
Set-Location $_root
function Step($_text) { Write-Host "`n== $_text" -ForegroundColor Cyan }

# ---- Checks ----
Step 'Checking'
$_node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $_node) { throw 'Install Node.js 22 LTS or newer from https://nodejs.org, then open a new PowerShell window.' }
$_version = [version]((& node --version).TrimStart('v'))
if ($_version -lt [version]'22.13.0') { throw "Node.js $_version is too old. Install 22.13 or newer." }
if ($_node.Source -like "$env:USERPROFILE*") { throw 'Node.js is installed for one user only. Install it again "for all users" from https://nodejs.org.' }
if (-not (Test-Path '..\web\public\index.html')) { throw 'The web folder is missing. Copy the whole Walkie folder to the server, not only "server".' }

if (-not (Test-Path 'config.json')) { Copy-Item 'config.example.json' 'config.json' }
$_config = Get-Content 'config.json' -Raw | ConvertFrom-Json
$_saved = [uri]$_config.publicUrl
if (-not $Domain) { $Domain = $_saved.Host }
if (-not $HttpsPort) { $HttpsPort = if ($_saved.Port -gt 0) { $_saved.Port } else { 443 } }
$Domain = ($Domain -replace '^https?://', '').TrimEnd('/').ToLower()
if ($Domain -like '*example.com' -or $Domain -notmatch '^([a-z0-9-]+\.)+[a-z]{2,}$') {
  throw 'Give your domain, for example:  -Domain cousins.yourdomain.com'
}
$_ownPort = $HttpsPort -ne 443
if ($_ownPort) {
  # Every browser refuses these ports.
  $_blocked = @(1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6679, 6697, 10080) + (6665..6669)
  if ($HttpsPort -lt 1024 -or $HttpsPort -gt 65535 -or $_blocked -contains $HttpsPort) { throw "Browsers do not open port $HttpsPort. Use 8443." }
  if ($Domain -notlike '*.duckdns.org') { throw 'A port of your own needs a duckdns.org name, because the certificate is made through DuckDNS.' }
  $Https = 'Caddy'
}
$_address = if ($_ownPort) { "${Domain}:$HttpsPort" } else { $Domain }
function Set-Value($_target, $_name, $_value) { $_target | Add-Member -NotePropertyName $_name -NotePropertyValue $_value -Force }
Set-Value $_config 'publicUrl' "https://$_address"
if (-not $_config.apns) { Set-Value $_config 'apns' ([pscustomobject]@{ keyFile = 'keys/AuthKey.p8'; keyId = ''; teamId = '' }) }
Set-Value $_config.apns 'bundleId' 'com.tss.thecousinverse'
if ($AppleKeyId) { Set-Value $_config.apns 'keyId' $AppleKeyId }
if ($AppleTeamId) { Set-Value $_config.apns 'teamId' $AppleTeamId }
if ($TestFlight) { Set-Value $_config 'testflightLink' $TestFlight }
$_config | ConvertTo-Json -Depth 5 | Set-Content 'config.json' -Encoding UTF8
$_port = $_config.port

New-Item -ItemType Directory -Force -Path 'data', 'keys' | Out-Null
$_key = 'keys\firebase-service-account.json'
if (-not (Test-Path $_key)) {
  Write-Warning "$_key is missing. Everything will work except waking closed Android phones (README, step 1)."
} else {
  $_project = (Get-Content $_key -Raw | ConvertFrom-Json).project_id
  if (-not $_project) { throw "$_key is not a service account key. In Firebase: Project settings, Service accounts, Generate new private key." }
  if (Test-Path '..\app\google-services.json') {
    $_appProject = (Get-Content '..\app\google-services.json' -Raw | ConvertFrom-Json).project_info.project_id
    if ($_appProject -ne $_project) { throw "The app belongs to Firebase project '$_appProject', but the server key to '$_project'. Both must be the same." }
  }
}

# Decide about https before anything is changed.
$_caddyDir = Join-Path $env:ProgramFiles 'CousinverseCaddy'
$_owners = @(Get-NetTCPConnection -State Listen -LocalPort $(if ($_ownPort) { $HttpsPort } else { 80, 443 }) -ErrorAction SilentlyContinue |
  ForEach-Object { Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue } | Sort-Object Id -Unique)
$_others = @($_owners | Where-Object { $_.Path -ne (Join-Path $_caddyDir 'caddy.exe') })
$_iisRuns = (Get-Service W3SVC -ErrorAction SilentlyContinue).Status -eq 'Running'
if ($Https -eq 'Auto') { $Https = if ($_iisRuns -and $_others) { 'IIS' } else { 'Caddy' } }
if ($Https -eq 'Caddy' -and $_others) {
  throw "The web port is already used by: $(($_others.ProcessName | Sort-Object -Unique) -join ', '). Use another port, for example -HttpsPort 8444, or tell Claude which program this is."
}
if ($Https -eq 'IIS') {
  Import-Module WebAdministration
  $_missing = @()
  if (-not (Get-WebGlobalModule -Name RewriteModule)) { $_missing += 'URL Rewrite: https://www.iis.net/downloads/microsoft/url-rewrite' }
  if (-not (Get-WebGlobalModule -Name ApplicationRequestRouting)) { $_missing += 'Application Request Routing: https://www.iis.net/downloads/microsoft/application-request-routing' }
  if (-not (Get-WebGlobalModule -Name WebSocketModule)) { $_missing += 'WebSocket Protocol: Server Manager, Add Roles and Features, Web Server (IIS), Application Development' }
  if ($_missing) { throw "IIS needs these first. Install them, then run this again:`n - $($_missing -join "`n - ")" }
}
Write-Host "Address: https://$_address    https by: $Https"

# ---- Server ----
Step 'Server'
if (Get-ScheduledTask -TaskName $_task -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $_task
  Start-Sleep -Seconds 2
}
if (Get-NetTCPConnection -State Listen -LocalPort $_port -ErrorAction SilentlyContinue) {
  throw "Port $_port is used by another program. Change ""port"" in config.json and run this again."
}
& npm.cmd ci --omit=dev
if ($LASTEXITCODE -ne 0) { throw 'npm could not install the server packages.' }

# The server runs as the low-rights Local Service account. It may write only inside "data",
# and only Administrators and that account may read the keys.
& icacls.exe $_root /grant '*S-1-5-19:(OI)(CI)RX' /T /Q | Out-Null
& icacls.exe (Resolve-Path '..\web').Path /grant '*S-1-5-19:(OI)(CI)RX' /T /Q | Out-Null
& icacls.exe (Join-Path $_root 'data') /grant '*S-1-5-19:(OI)(CI)M' /T /Q | Out-Null
& icacls.exe (Join-Path $_root 'keys') /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-19:(OI)(CI)RX' /Q | Out-Null

function Register-Server($_name, $_program, $_arguments, $_folder, $_user) {
  # Starts with Windows, and every 5 minutes again in case it stopped.
  $_triggers = @(
    (New-ScheduledTaskTrigger -AtStartup),
    (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5))
  )
  $_settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
  $_action = New-ScheduledTaskAction -Execute $_program -Argument $_arguments -WorkingDirectory $_folder
  $_principal = New-ScheduledTaskPrincipal -UserId $_user -LogonType ServiceAccount
  Register-ScheduledTask -TaskName $_name -Action $_action -Trigger $_triggers -Principal $_principal -Settings $_settings -Force | Out-Null
  Start-ScheduledTask -TaskName $_name
}
Register-Server $_task $_node.Source '--disable-warning=ExperimentalWarning src\index.js --log' $_root 'NT AUTHORITY\LOCAL SERVICE'

$_health = $null
for ($_try = 0; $_try -lt 15 -and -not $_health; $_try++) {
  Start-Sleep -Seconds 1
  try { $_health = Invoke-RestMethod "http://127.0.0.1:$_port/health" -TimeoutSec 3 } catch { }
}
if (-not $_health) {
  if (Test-Path 'data\server.log') { Get-Content 'data\server.log' -Tail 15 }
  throw 'The server did not start. The reason should be in the lines above.'
}
Write-Host 'The server is running.'

# ---- https ----
if ($Https -eq 'Caddy') {
  Step 'https with Caddy'
  $_exe = Join-Path $_caddyDir 'caddy.exe'
  if (Get-ScheduledTask -TaskName $_caddyTask -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $_caddyTask
    Start-Sleep -Seconds 2
  }
  New-Item -ItemType Directory -Force -Path $_caddyDir | Out-Null
  # Only administrators and Caddy's own account may read this folder, as it can hold the DuckDNS token.
  & icacls.exe $_caddyDir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-20:(OI)(CI)M' /Q | Out-Null
  $_envFile = Join-Path $_caddyDir 'duckdns.env'
  if ($_ownPort -and ($NewDuckDnsToken -or -not (Test-Path $_envFile))) {
    $_secret = Read-Host 'Paste your DuckDNS token (it stays hidden, and only on this server)' -AsSecureString
    $_token = ([Net.NetworkCredential]::new('', $_secret).Password).Trim()
    if ($_token -notmatch '^[0-9a-f-]{36}$') { throw 'That is not a DuckDNS token. Copy it from the top of the duckdns.org page and run this again.' }
    Set-Content $_envFile "DUCKDNS_TOKEN=$_token" -Encoding ASCII
  }
  $_fits = (Test-Path $_exe) -and (-not $_ownPort -or ((& $_exe list-modules) -contains 'dns.providers.duckdns'))
  if (-not $_fits) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest 'https://caddyserver.com/api/download?os=windows&arch=amd64&p=github.com/caddy-dns/duckdns' -OutFile "$_exe.new" -UseBasicParsing
    Move-Item "$_exe.new" $_exe -Force
  }
  $_storage = (Join-Path $_caddyDir 'data') -replace '\\', '/'
  $_log = (Join-Path $_caddyDir 'caddy.log') -replace '\\', '/'
  $_global = if ($_ownPort) { "`tauto_https disable_redirects" } else { '' }
  $_tls = if ($_ownPort) { "`ttls {`n`t`tdns duckdns {env.DUCKDNS_TOKEN}`n`t}" } else { '' }
  @"
{
	storage file_system "$_storage"
	log {
		output file "$_log"
	}
$_global
}
$_address {
$_tls
	reverse_proxy 127.0.0.1:$_port
}
"@ | Set-Content (Join-Path $_caddyDir 'Caddyfile') -Encoding ASCII
  $_rule = if ($_ownPort) { "Cousinverse web $HttpsPort" } else { 'Cousinverse web' }
  if (-not (Get-NetFirewallRule -DisplayName $_rule -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $_rule -Direction Inbound -Protocol TCP -LocalPort $(if ($_ownPort) { $HttpsPort } else { 80, 443 }) -Action Allow | Out-Null
  }
  $_run = 'run --config Caddyfile' + $(if ($_ownPort) { ' --envfile duckdns.env' })
  Register-Server $_caddyTask $_exe $_run $_caddyDir 'NT AUTHORITY\NETWORK SERVICE'
} else {
  Step 'https with IIS'
  $_site = 'Cousinverse'
  $_folder = Join-Path $env:SystemDrive 'inetpub\cousinverse'
  New-Item -ItemType Directory -Force -Path $_folder | Out-Null
  @"
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <system.webServer>
    <modules>
      <remove name="WebDAVModule" />
    </modules>
    <rewrite>
      <rules>
        <rule name="Certificate check" stopProcessing="true">
          <match url="^\.well-known/acme-challenge/" />
          <action type="None" />
        </rule>
        <rule name="Always https" stopProcessing="true">
          <match url="(.*)" />
          <conditions><add input="{HTTPS}" pattern="off" /></conditions>
          <action type="Redirect" url="https://{HTTP_HOST}/{R:1}" redirectType="Permanent" />
        </rule>
        <rule name="To the server" stopProcessing="true">
          <match url="(.*)" />
          <action type="Rewrite" url="http://127.0.0.1:$_port/{R:1}" />
        </rule>
      </rules>
    </rewrite>
  </system.webServer>
</configuration>
"@ | Set-Content (Join-Path $_folder 'web.config') -Encoding UTF8
  Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter 'system.webServer/proxy' -Name 'enabled' -Value 'True'
  if (-not (Get-Website | Where-Object { $_.Name -eq $_site })) {
    New-Website -Name $_site -PhysicalPath $_folder -Port 80 -HostHeader $Domain | Out-Null
  } elseif (-not (Get-WebBinding -Name $_site -HostHeader $Domain)) {
    New-WebBinding -Name $_site -Protocol http -Port 80 -HostHeader $Domain
  }
  if (-not (Get-WebBinding -Name $_site -Protocol https)) {
    Write-Warning "One step is left: the free https certificate. Download win-acme from https://www.win-acme.com, run wacs.exe as Administrator, press N, choose the site '$_site' and accept the suggestions. Then run this script again to check."
  }
}

# ---- Result ----
Step 'Checking from the outside'
$_public = $null
for ($_try = 0; $_try -lt 24 -and -not $_public; $_try++) {
  try { $_public = Invoke-RestMethod "https://$_address/health" -TimeoutSec 5 } catch { Start-Sleep -Seconds 5 }
}
Set-Content '..\server-url.txt' "https://$_address" -Encoding ASCII
$_code = (Select-String -Path 'data\server.log' -Pattern 'Invite code\s*:\s*([A-Z2-9]{8})' | Select-Object -Last 1).Matches.Groups[1].Value
Write-Host ''
if ($_public) { Write-Host "Ready: https://$_address" -ForegroundColor Green }
else {
  Write-Warning "The server runs, but https://$_address does not answer yet. Check that the domain points to this server's live IP and that the router forwards $(if ($_ownPort) { "port $HttpsPort" } else { 'ports 80 and 443' }). If it opens on your phone with mobile data, all is well."
}
Write-Host "Admin website   : https://$_address"
Write-Host "Invite code     : $_code   (the first person to join becomes admin, so join first)"
Write-Host "Android wake-up : $(if ($_health.push.android) { 'ready' } else { 'NOT READY, see README step 1' })"
Write-Host "iPhone wake-up  : $(if ($_health.push.iphone) { 'ready' } else { 'not set up yet' })"
