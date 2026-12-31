# Builds the Android app. Needs Node.js 22+ and Android Studio.
#   powershell -ExecutionPolicy Bypass -File .\build-android.ps1
# It uses the server address that install-server.ps1 saved. Another server:  -Server https://...
param([string]$Server, [switch]$AllowHttp)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not $Server) {
  if (-not (Test-Path '..\server-url.txt')) { throw 'Give the server address, for example  -Server https://cousins.yourdomain.com' }
  $Server = (Get-Content '..\server-url.txt' -Raw).Trim()
}
if (-not $AllowHttp -and $Server -notmatch '^https://') { throw 'The server address must start with https://' }
if (-not (Test-Path 'google-services.json')) {
  Write-Warning 'google-services.json is missing. The app will build, but closed phones will not play talks (see README, step 1).'
}
if (-not $env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr' }
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
foreach ($_path in $env:JAVA_HOME, $env:ANDROID_HOME) { if (-not (Test-Path $_path)) { throw "Not found: $_path. Install Android Studio and open it once." } }

$env:COUSINVERSE_SERVER = $Server.TrimEnd('/')
$env:ALLOW_HTTP = if ($AllowHttp) { '1' } else { '0' }

# Your own signing key. Phones accept updates only from the same key, so back up the "keys" folder.
$_keys = Join-Path $PSScriptRoot 'keys'
$_store = Join-Path $_keys 'cousinverse.jks'
$_secret = Join-Path $_keys 'password.txt'
if (-not (Test-Path $_store)) {
  New-Item -ItemType Directory -Force -Path $_keys | Out-Null
  $_password = [guid]::NewGuid().ToString('N')
  Set-Content -Path $_secret -Value $_password -NoNewline
  & "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -keystore $_store -alias cousinverse -keyalg RSA -keysize 2048 -validity 10000 `
    -storepass $_password -keypass $_password -dname 'CN=The Cousinverse, O=CNS'
  if ($LASTEXITCODE -ne 0) { throw 'Could not make the signing key.' }
}
$_password = Get-Content $_secret -Raw

# Installing the packages again would throw away everything that is already built.
$_installed = Get-Item 'node_modules\.package-lock.json' -ErrorAction SilentlyContinue
if (-not $_installed -or $_installed.LastWriteTime -lt (Get-Item 'package-lock.json').LastWriteTime) {
  & npm.cmd ci
  if ($LASTEXITCODE -ne 0) { throw 'npm could not install the app packages.' }
}
& npx.cmd expo prebuild --platform android --clean --no-install
if ($LASTEXITCODE -ne 0) { throw 'Could not make the Android project.' }

$_log = Join-Path $PSScriptRoot 'build-android.log'
$_gradle = @(
  'assembleRelease',
  # Windows allows 260 characters in a path. This makes CMake shorten the ones that would be longer.
  '-Pexpo.android.cmakeObjectPathMax=240',
  # Real phones only. The other two kinds are for emulators and double the build time.
  '-PreactNativeArchitectures=arm64-v8a,armeabi-v7a',
  '-Dorg.gradle.jvmargs=-Xmx3072m -XX:MaxMetaspaceSize=1024m',
  "-Pandroid.injected.signing.store.file=$_store",
  "-Pandroid.injected.signing.store.password=$_password",
  '-Pandroid.injected.signing.key.alias=cousinverse',
  "-Pandroid.injected.signing.key.password=$_password"
)
Push-Location android
try {
  $ErrorActionPreference = 'Continue' # Gradle writes warnings where PowerShell expects errors.
  & .\gradlew.bat @_gradle 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath $_log
  $_result = $LASTEXITCODE
} finally {
  $ErrorActionPreference = 'Stop'
  Pop-Location
}
if ($_result -ne 0) {
  Write-Host "`n===== The reason (send this part to Claude) =====" -ForegroundColor Yellow
  $_lines = Get-Content $_log
  $_lines | Where-Object { $_ -match '^e: |error:|FAILED$|ninja: ' } | Select-Object -First 25
  $_start = ($_lines | Select-String -SimpleMatch '* What went wrong' | Select-Object -First 1).LineNumber
  if ($_start) { $_lines[($_start - 1)..([Math]::Min($_start + 20, $_lines.Count - 1))] }
  throw "The Android build failed. The full log is $_log"
}

Copy-Item 'android\app\build\outputs\apk\release\app-release.apk' 'cousinverse.apk' -Force
Copy-Item 'cousinverse.apk' '..\web\public\cousinverse.apk' -Force
Write-Host 'Ready: cousinverse.apk. The invite page offers it from web\public. If the server is another PC, copy it to web\public there.'
