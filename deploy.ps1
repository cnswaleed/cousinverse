# Puts The Cousinverse on Firebase: database, storage, voice server, morning reminders and the admin website.
# Run it again at any time to update.
#
#   powershell -ExecutionPolicy Bypass -File .\deploy.ps1
#
# For iPhone, once:  add  -AppleKeyId ABC123 -AppleTeamId XYZ789  after saving server\keys\AuthKey.p8
# For TestFlight:    add  -TestFlight https://testflight.apple.com/join/...
param([string]$AppleKeyId, [string]$AppleTeamId, [string]$TestFlight, [string]$Region = 'asia-south1')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Step($_text) { Write-Host "`n== $_text" -ForegroundColor Cyan }
function Google {
  & gcloud.cmd @args --project=$_project --quiet
  if ($LASTEXITCODE -ne 0) { throw "This Google Cloud step failed: gcloud $($args[0..2] -join ' '). The reason is in the lines above." }
}
function GoogleHas {
  $ErrorActionPreference = 'Continue'
  & gcloud.cmd @args --project=$_project --quiet 2>&1 | Out-Null
  return $LASTEXITCODE -eq 0
}

# ---- Checks ----
foreach ($_tool in 'gcloud.cmd', 'npx.cmd') {
  if (-not (Get-Command $_tool -ErrorAction SilentlyContinue)) {
    throw "$_tool was not found. Install the Google Cloud CLI and Node.js 22, then open a new PowerShell window."
  }
}
if (-not (Test-Path 'app\google-services.json')) { throw 'Save google-services.json from the Firebase console in the app folder first.' }
$_services = Get-Content 'app\google-services.json' -Raw | ConvertFrom-Json
$_project = $_services.project_info.project_id
$_packages = @($_services.client | ForEach-Object { $_.client_info.android_client_info.package_name })
if ($_packages -notcontains 'com.tss.thecousinverse') { throw "google-services.json is for '$($_packages -join ', ')', not com.tss.thecousinverse." }
Write-Host "Firebase project: $_project"

$_account = & gcloud.cmd auth list --filter=status:ACTIVE '--format=value(account)'
if (-not $_account) {
  Step 'Sign in to Google (your browser opens)'
  & gcloud.cmd auth login
  if ($LASTEXITCODE -ne 0) { throw 'The Google sign-in was not finished.' }
}
$_billing = & gcloud.cmd billing projects describe $_project '--format=value(billingEnabled)'
if ("$_billing".Trim() -ne 'True') { throw "Project $_project is not on the Blaze plan yet, or this Google account does not own it. In the Firebase console choose Upgrade, then run this again. To change account: gcloud auth login" }

# Remembered between runs.
$_settingsFile = Join-Path $PSScriptRoot 'deploy-settings.json'
$_settings = @{ appleKeyId = ''; appleTeamId = ''; testFlight = '' }
if (Test-Path $_settingsFile) {
  $_saved = Get-Content $_settingsFile -Raw | ConvertFrom-Json
  foreach ($_name in @($_settings.Keys)) { if ($_saved.$_name) { $_settings[$_name] = $_saved.$_name } }
}
if ($AppleKeyId) { $_settings.appleKeyId = $AppleKeyId }
if ($AppleTeamId) { $_settings.appleTeamId = $AppleTeamId }
if ($TestFlight) { $_settings.testFlight = $TestFlight }
$_settings | ConvertTo-Json | Set-Content $_settingsFile -Encoding ASCII

# ---- Google Cloud ----
Step 'Switching on the Google services (the first time takes a few minutes)'
Google services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com firestore.googleapis.com `
  storage.googleapis.com fcm.googleapis.com cloudscheduler.googleapis.com secretmanager.googleapis.com iam.googleapis.com

Step 'Database and storage'
if (-not (GoogleHas firestore databases describe '--database=(default)')) {
  Google firestore databases create '--database=(default)' "--location=$Region" --type=firestore-native
}
$_bucket = "$_project-cousinverse"
if (-not (GoogleHas storage buckets describe "gs://$_bucket")) {
  Google storage buckets create "gs://$_bucket" "--location=$Region" --uniform-bucket-level-access --public-access-prevention
}

Step 'Server accounts with only the rights they need'
$_accounts = @{
  'cousinverse-server' = 'roles/datastore.user', 'roles/firebasecloudmessaging.admin'
  'cousinverse-build'  = @('roles/run.builder')
}
foreach ($_name in $_accounts.Keys) {
  $_mail = "$_name@$_project.iam.gserviceaccount.com"
  if (-not (GoogleHas iam service-accounts describe $_mail)) {
    Google iam service-accounts create $_name "--display-name=$_name"
    Start-Sleep -Seconds 15
  }
  foreach ($_role in $_accounts[$_name]) {
    & gcloud.cmd projects add-iam-policy-binding $_project "--member=serviceAccount:$_mail" "--role=$_role" --condition=None --quiet | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not give $_name the right $_role." }
  }
}
$_server = "cousinverse-server@$_project.iam.gserviceaccount.com"
Google storage buckets add-iam-policy-binding "gs://$_bucket" "--member=serviceAccount:$_server" --role=roles/storage.objectAdmin | Out-Null

$_web = "https://$_project.web.app"
$_values = "PROJECT_ID=$_project,BUCKET=$_bucket,PUBLIC_URL=$_web"
$_extra = @()
if ((Test-Path 'server\keys\AuthKey.p8') -and $_settings.appleKeyId -and $_settings.appleTeamId) {
  Step 'Apple key'
  if (-not (GoogleHas secrets describe cousinverse-apns)) { Google secrets create cousinverse-apns --replication-policy=automatic }
  if ($AppleKeyId -or -not (GoogleHas secrets versions describe latest --secret=cousinverse-apns)) {
    Google secrets versions add cousinverse-apns '--data-file=server\keys\AuthKey.p8'
  }
  Google secrets add-iam-policy-binding cousinverse-apns "--member=serviceAccount:$_server" --role=roles/secretmanager.secretAccessor | Out-Null
  $_values += ",APNS_KEY_ID=$($_settings.appleKeyId),APNS_TEAM_ID=$($_settings.appleTeamId)"
  $_extra += '--update-secrets=APNS_KEY=cousinverse-apns:latest'
}

Step 'Voice server (3 to 6 minutes)'
# One instance only: all cousins must meet on the same line.
Google run deploy cousinverse --source=server "--region=$Region" "--service-account=$_server" `
  "--build-service-account=projects/$_project/serviceAccounts/cousinverse-build@$_project.iam.gserviceaccount.com" `
  --allow-unauthenticated --min-instances=0 --max-instances=1 --concurrency=300 --timeout=3600 --cpu=1 --memory=512Mi `
  "--update-env-vars=$_values" @_extra
$_url = "$(& gcloud.cmd run services describe cousinverse "--region=$Region" "--project=$_project" '--format=value(status.url)')".Trim()
if (-not $_url.StartsWith('https://')) { throw 'The server address could not be read.' }
Set-Content 'server-url.txt' $_url -Encoding ASCII

Step 'Morning reminders (9 AM)'
$_verb = if (GoogleHas scheduler jobs describe cousinverse-reminders "--location=$Region") { 'update' } else { 'create' }
Google scheduler jobs $_verb http cousinverse-reminders "--location=$Region" '--schedule=0 9 * * *' --time-zone=Asia/Karachi `
  "--uri=$_url/tasks/reminders" --http-method=POST | Out-Null

# ---- Website ----
Step 'Admin website (a second sign-in may open in your browser)'
Set-Content 'web\public\config.js' "window.COUSINVERSE_API = '$_url';`nwindow.COUSINVERSE_TESTFLIGHT = '$($_settings.testFlight)';" -Encoding ASCII
Push-Location web
try {
  & npx.cmd --yes firebase-tools@16 login
  if ($LASTEXITCODE -ne 0) { throw 'The Firebase sign-in was not finished.' }
  & npx.cmd --yes firebase-tools@16 deploy --only 'hosting,firestore:rules' --project $_project
  if ($LASTEXITCODE -ne 0) { throw 'The website could not be published.' }
} finally { Pop-Location }

Step 'Checking'
$_health = Invoke-RestMethod "$_url/health" -TimeoutSec 60
$_code = ''
for ($_try = 0; $_try -lt 6 -and -not $_code; $_try++) {
  Start-Sleep -Seconds 5
  $_lines = & gcloud.cmd logging read 'resource.type=cloud_run_revision AND resource.labels.service_name=cousinverse AND textPayload:\"Invite code\"' `
    --limit=1 '--format=value(textPayload)' "--project=$_project"
  if ("$_lines" -match ':\s*([A-Z2-9]{8})') { $_code = $Matches[1] }
}
Write-Host "`nReady." -ForegroundColor Green
Write-Host "Admin website : $_web"
Write-Host "Server        : $_url"
Write-Host "Invite code   : $(if ($_code) { $_code } else { 'open console.cloud.google.com, Cloud Run, cousinverse, Logs, and look for "Invite code"' })   (the first person to join becomes admin, so join first)"
Write-Host "Android wake-up: $($_health.push.android)    iPhone wake-up: $($_health.push.iphone)"
