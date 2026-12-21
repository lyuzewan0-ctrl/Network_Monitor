param([ValidateSet('start','stop','status')][string]$Action='status',
      [string]$Sdk=(Join-Path $PSScriptRoot '..\diagnostics\research'))
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $Sdk).Path
$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME=$root
$env:ANDROID_USER_HOME=Join-Path $root 'nm-user-v1'
$env:ANDROID_EMULATOR_HOME=$env:ANDROID_USER_HOME
$env:ANDROID_AVD_HOME=Join-Path $env:ANDROID_USER_HOME 'avd'
$env:ANDROID_ADB_SERVER_PORT='15037'
$env:ANDROID_SERIAL='emulator-5576'
$env:ANDROID_SDK_HOME=$env:ANDROID_USER_HOME
$adb=Join-Path $root 'platform-tools\adb.exe'
$avd=Join-Path $env:ANDROID_AVD_HOME 'nm-isolated.avd'
$emu=Join-Path $root 'emulator\emulator.exe'
function Invoke-LabAdb { & $adb -P 15037 -s emulator-5576 @args }
if($Action -eq 'start'){
 foreach($port in 15037,5576,5577){
  $probe=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$port)
  try{$probe.Start()}finally{$probe.Stop()}
 }
 if(!(Test-Path -LiteralPath "$root\x86_64\system.img")){throw 'Extract AOSP 33 x86_64 into the isolated SDK first'}
 New-Item -ItemType Directory -Path $avd -Force | Out-Null
 Set-Content -LiteralPath "$env:ANDROID_AVD_HOME\nm-isolated.ini" -Encoding ascii -Value "avd.ini.encoding=UTF-8","path=$avd","target=android-33"
 Set-Content -LiteralPath "$avd\config.ini" -Encoding ascii -Value @(
  'AvdId=nm-isolated','avd.ini.displayname=NM Isolated','abi.type=x86_64','hw.cpu.arch=x86_64',
  'image.sysdir.1=x86_64\','hw.cpu.ncore=2','hw.ramSize=2048','hw.lcd.width=720','hw.lcd.height=1280',
  'hw.lcd.density=320','hw.keyboard=yes','hw.camera.back=none','hw.camera.front=none','hw.gps=no',
  'hw.audioInput=no','disk.dataPartition.size=3G','tag.id=default','PlayStore.enabled=false','showDeviceFrame=no'
 )
 & $adb -P 15037 start-server
 if($LASTEXITCODE){throw 'ADB startup failed'}
 $arguments=@('-avd','nm-isolated','-port','5576','-no-snapshot','-no-window','-no-metrics','-no-audio','-no-boot-anim',
  '-no-location-ui','-gpu','swiftshader_indirect','-no-skin','-dns-server','127.0.0.1','-http-proxy','http://127.0.0.1:1')
 $proc=Start-Process -FilePath $emu -WorkingDirectory $root -WindowStyle Hidden -ArgumentList $arguments -PassThru -RedirectStandardOutput "$root\android.log" -RedirectStandardError "$root\android.err"
 $ok=$false
 for($i=0;$i -lt 100;$i++){
  Start-Sleep -Seconds 2
  if($proc.HasExited){throw 'Emulator exited, check android.log'}
  if((Invoke-LabAdb shell getprop sys.boot_completed 2>$null) -eq '1'){$ok=$true;break}
 }
 if(!$ok){throw 'Emulator boot timed out'}
}
if((Invoke-LabAdb emu avd name | Select-Object -First 1) -ne 'nm-isolated'){throw 'Unexpected emulator'}
if($Action -eq 'stop'){
 Invoke-LabAdb emu kill
 & $adb -P 15037 kill-server
 exit
}
if($Action -eq 'start'){
 Invoke-LabAdb shell svc wifi disable
 Invoke-LabAdb shell svc data disable
 Invoke-LabAdb shell settings put global captive_portal_mode 0
 Invoke-LabAdb shell settings put global private_dns_mode off
 Invoke-LabAdb shell settings put global window_animation_scale 0
 Invoke-LabAdb shell settings put global transition_animation_scale 0
 Invoke-LabAdb shell settings put global animator_duration_scale 0
 foreach($item in @{
  'cmfa-2.11.38-meta-x86_64-release.apk'='24880b9b776097e2c302c41b05d56d8c629a688fb103de1615eaa929dc46ef4d'
  'v2rayNG_2.3.15_x86_64.apk'='6c5276597d913c1330334b99d03b273201834cf475ab6aa709f7413097613bd5'
 }.GetEnumerator()){
  $apk=Join-Path $root $item.Key
  if((Get-FileHash -LiteralPath $apk).Hash -ne $item.Value){throw 'Unexpected APK hash'}
  Invoke-LabAdb install -r $apk
  if($LASTEXITCODE){throw 'APK install failed'}
 }
}
Invoke-LabAdb shell getprop ro.build.version.sdk
Invoke-LabAdb shell pm list packages -3
