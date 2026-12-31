param([string]$Toolchain = "$PSScriptRoot\..\..\deepseek-local-android-toolchain", [string]$SigningKey = "")
$ErrorActionPreference = 'Stop'
if ($SigningKey) { $SigningKey = (Resolve-Path -LiteralPath $SigningKey).Path }
$jdk = (Resolve-Path "$Toolchain\jdk21-full\jdk-21.0.13.1+2").Path
$tools = (Resolve-Path "$Toolchain\android-15").Path
$platform = (Resolve-Path "$Toolchain\android-35\android.jar").Path
$shared = (Resolve-Path "$PSScriptRoot\..").Path
$build = Join-Path $PSScriptRoot 'build'
$stage = Join-Path $build "tmp\apk-$([guid]::NewGuid().ToString('N'))"
$version = (Get-Content "$PSScriptRoot\package.json" -Raw | ConvertFrom-Json).version
$apk = Join-Path $build "Singula-Code-$version.apk"
function Invoke-CodeTool([string]$Tool, [string[]]$Parameters) {
    & $Tool @Parameters
    if ($LASTEXITCODE -ne 0) { throw "$Tool failed with exit code $LASTEXITCODE" }
}
$oldTemp, $oldTmp = $env:TEMP, $env:TMP
New-Item -ItemType Directory -Path $stage,"$stage\classes","$stage\dex","$stage\generated" -Force | Out-Null
$env:TEMP = $env:TMP = Join-Path $build 'tmp'
Push-Location $stage
try {
    Invoke-CodeTool node @("$PSScriptRoot\build-web.mjs")
    Copy-Item -LiteralPath "$PSScriptRoot\android\AndroidManifest.xml",$platform,"$tools\aapt2.exe","$tools\zipalign.exe" -Destination .
    Copy-Item -LiteralPath "$PSScriptRoot\android\res" -Destination . -Recurse
    Invoke-CodeTool .\aapt2.exe @('compile','--dir','res','-o','resources.zip')
    Invoke-CodeTool .\aapt2.exe @('link','-I','android.jar','--manifest','AndroidManifest.xml','--java','generated','-o','unsigned.apk','resources.zip')
    $sources = @(Get-ChildItem "$PSScriptRoot\android",'.\generated' -Filter '*.java' -File -Recurse | ForEach-Object FullName)
    $sources += "$shared\android\src\local\deepseek\chat\CodeSecrets.java"
    $sources += "$shared\android\src\local\deepseek\chat\GatewayLanBridge.java"
    $sources += "$shared\android\src\local\deepseek\chat\LanTransport.java"
    Invoke-CodeTool "$jdk\bin\javac.exe" (@('--release','8','-encoding','UTF-8','-classpath','android.jar','-d','classes') + $sources)
    $classes = @(Get-ChildItem '.\classes' -Filter '*.class' -Recurse -File | ForEach-Object FullName)
    Invoke-CodeTool "$jdk\bin\java.exe" (@('-cp',"$tools\lib\d8.jar",'com.android.tools.r8.D8','--min-api','26','--lib','android.jar','--output','dex') + $classes)
    $web = Join-Path $PSScriptRoot 'dist'
    $files = @{'classes.dex' = "$stage\dex\classes.dex"}
    foreach ($file in Get-ChildItem -LiteralPath $web -File -Recurse) {
        $files['assets/' + [IO.Path]::GetRelativePath($web, $file.FullName).Replace('\','/')] = $file.FullName
    }
    $archive = [IO.Compression.ZipFile]::Open("$stage\unsigned.apk", 'Update')
    try {
        foreach ($entry in $files.GetEnumerator()) {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $entry.Value, $entry.Key) | Out-Null
        }
    } finally { $archive.Dispose() }
    Invoke-CodeTool .\zipalign.exe @('-f','4','unsigned.apk','aligned.apk')
    $key = if ($SigningKey) { $SigningKey } else { "$build\debug.keystore" }
    if (!(Test-Path -LiteralPath $key)) {
        if ($SigningKey) { throw "Specified signing key is missing." }
        Invoke-CodeTool "$jdk\bin\keytool.exe" @('-genkeypair','-keystore',$key,'-storepass','android','-keypass','android','-alias','androiddebugkey','-keyalg','RSA','-keysize','2048','-validity','10000','-dname','CN=Android Debug,O=Android,C=US')
    }
    $signer = "$tools\lib\apksigner.jar"
    Invoke-CodeTool "$jdk\bin\java.exe" @('-jar',$signer,'sign','--ks',$key,'--ks-pass','pass:android','--key-pass','pass:android','--out','code.apk','aligned.apk')
    Invoke-CodeTool "$jdk\bin\java.exe" @('-jar',$signer,'verify','--verbose','code.apk')
    $archive = [IO.Compression.ZipFile]::OpenRead("$stage\code.apk")
    try {
        foreach ($entry in $files.GetEnumerator()) {
            $stream = $archive.GetEntry($entry.Key).Open()
            try {
                if ((Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash -LiteralPath $entry.Value).Hash) {
                    throw "APK mismatch for $($entry.Key)"
                }
            } finally { $stream.Dispose() }
        }
        Write-Host "Verified classes.dex and $($files.Count - 1) web assets"
    } finally { $archive.Dispose() }
    Copy-Item -LiteralPath 'code.apk' -Destination $apk -Force
    Get-Item -LiteralPath $apk
} finally {
    Pop-Location
    $env:TEMP, $env:TMP = $oldTemp, $oldTmp
    $actual = (Resolve-Path -LiteralPath $stage).Path
    if ([IO.Path]::GetDirectoryName($actual) -eq (Resolve-Path "$build\tmp").Path -and [IO.Path]::GetFileName($actual) -match '^apk-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $actual -Recurse -Force
    }
}
