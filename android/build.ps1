param(
    [string]$Sdk = "$env:LOCALAPPDATA/Android/Sdk",
    [string]$Jdk = $env:JAVA_HOME,
    [string]$Output = "$PSScriptRoot/build",
    [string]$KeyStore = "$PSScriptRoot/build/pharmacy-demo.jks",
    [switch]$AllowLanHttp
)
$ErrorActionPreference = 'Stop'
if (!$Jdk) { $Jdk = "$env:ProgramFiles/Android/Android Studio/jre" }
$env:JAVA_HOME = (Resolve-Path $Jdk).Path
$tools = (Resolve-Path (Join-Path $Sdk 'build-tools/32.0.0')).Path
$platform = (Resolve-Path (Join-Path $Sdk 'platforms/android-32/android.jar')).Path
$manifest = if ($AllowLanHttp) { Join-Path $PSScriptRoot 'AndroidManifest.lan.xml' } else { Join-Path $PSScriptRoot 'AndroidManifest.xml' }
$javaBin = Join-Path $env:JAVA_HOME 'bin'
$null = New-Item -ItemType Directory -Path $Output -Force
$workspace = Join-Path (Resolve-Path $Output).Path ('build-' + [Guid]::NewGuid().ToString('N'))
$classes = (New-Item -ItemType Directory -Path (Join-Path $workspace 'classes') -Force).FullName
$policyClasses = (New-Item -ItemType Directory -Path (Join-Path $workspace 'policy-tests') -Force).FullName
$resZip = Join-Path $workspace 'resources.zip'
$unsigned = Join-Path $workspace 'unsigned.apk'
$aligned = Join-Path $workspace 'aligned.apk'
$signed = Join-Path $workspace 'modern-pharmacy.apk'

function Invoke-BuildTool($File, [string[]]$Arguments) {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Failed Android build step: $File" }
}
Invoke-BuildTool (Join-Path $tools 'aapt2.exe') @('compile','--dir',"$PSScriptRoot/res",'-o',$resZip)
Invoke-BuildTool (Join-Path $tools 'aapt2.exe') @('link','-o',$unsigned,'-I',$platform,'--manifest',$manifest,$resZip)
Invoke-BuildTool (Join-Path $javaBin 'javac.exe') @('-encoding','UTF-8','-source','1.8','-target','1.8','-d',$policyClasses,
    "$PSScriptRoot/src/com/modernpharmacy/app/NetworkPolicy.java",
    "$PSScriptRoot/test/com/modernpharmacy/app/NetworkPolicyTest.java")
Invoke-BuildTool (Join-Path $javaBin 'java.exe') @('-cp',$policyClasses,'com.modernpharmacy.app.NetworkPolicyTest')
Invoke-BuildTool (Join-Path $javaBin 'javac.exe') @('-encoding','UTF-8','-source','1.8','-target','1.8','-classpath',$platform,'-d',$classes,
    "$PSScriptRoot/src/com/modernpharmacy/app/NetworkPolicy.java",
    "$PSScriptRoot/src/com/modernpharmacy/app/PrescriptionFileProvider.java",
    "$PSScriptRoot/src/com/modernpharmacy/app/MainActivity.java")
$compiled = @(Get-ChildItem -LiteralPath $classes -Filter '*.class' -Recurse | Select-Object -ExpandProperty FullName)
Invoke-BuildTool (Join-Path $javaBin 'java.exe') (@('-cp',(Join-Path $tools 'lib/d8.jar'),'com.android.tools.r8.D8','--min-api','24','--lib',$platform,'--output',$workspace) + $compiled)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::Open($unsigned, [IO.Compression.ZipArchiveMode]::Update)
try { [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Join-Path $workspace 'classes.dex'), 'classes.dex') | Out-Null }
finally { $archive.Dispose() }
Invoke-BuildTool (Join-Path $tools 'zipalign.exe') @('-f','4',$unsigned,$aligned)

$secretPath = "$KeyStore.password"
$null = New-Item -ItemType Directory -Force (Split-Path -Parent ([IO.Path]::GetFullPath($KeyStore)))
if (!$env:PHARMACY_ANDROID_SIGN_PASSWORD) {
    if (Test-Path -LiteralPath $secretPath) {
        $env:PHARMACY_ANDROID_SIGN_PASSWORD = [IO.File]::ReadAllText([IO.Path]::GetFullPath($secretPath))
    } elseif (Test-Path -LiteralPath $KeyStore) {
        throw 'Set PHARMACY_ANDROID_SIGN_PASSWORD for the existing signing key.'
    } else {
        $bytes = New-Object byte[] 24
        $random = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $random.GetBytes($bytes) } finally { $random.Dispose() }
        $env:PHARMACY_ANDROID_SIGN_PASSWORD = [Convert]::ToBase64String($bytes)
        [IO.File]::WriteAllText([IO.Path]::GetFullPath($secretPath), $env:PHARMACY_ANDROID_SIGN_PASSWORD)
    }
}
if (!(Test-Path -LiteralPath $KeyStore)) {
    Invoke-BuildTool (Join-Path $javaBin 'keytool.exe') @('-genkeypair','-keystore',$KeyStore,'-alias','pharmacy','-keyalg','RSA','-keysize','2048','-validity','10000','-dname','CN=Modern Pharmacy Demo','-storepass:env','PHARMACY_ANDROID_SIGN_PASSWORD','-keypass:env','PHARMACY_ANDROID_SIGN_PASSWORD')
}
Invoke-BuildTool (Join-Path $tools 'apksigner.bat') @('sign','--ks',$KeyStore,'--ks-key-alias','pharmacy','--ks-pass','env:PHARMACY_ANDROID_SIGN_PASSWORD','--key-pass','env:PHARMACY_ANDROID_SIGN_PASSWORD','--out',$signed,$aligned)
Invoke-BuildTool (Join-Path $tools 'apksigner.bat') @('verify','--verbose',$signed)
Invoke-BuildTool (Join-Path $tools 'aapt.exe') @('dump','badging',$signed)
Copy-Item -LiteralPath $signed -Destination (Join-Path $Output 'modern-pharmacy.apk') -Force
