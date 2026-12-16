param(
    [Parameter(Mandatory)] [string] $Jdk,
    [Parameter(Mandatory)] [string] $BuildTools,
    [Parameter(Mandatory)] [string] $AndroidJar,
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]*\.apk$')] [string] $OutputName,
    [switch] $Recovery,
    [switch] $RecoveryLite,
    [string] $UsbRecoveryPublicKey,
    [string] $UsbRestoreWork
)

$ErrorActionPreference = 'Stop'
$Jdk = (Resolve-Path -LiteralPath $Jdk).Path
$BuildTools = (Resolve-Path -LiteralPath $BuildTools).Path
$AndroidJar = (Resolve-Path -LiteralPath $AndroidJar).Path
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if ($RecoveryLite) { $Recovery = $true }
if ($UsbRestoreWork -and (-not $RecoveryLite -or -not $OutputName -or $UsbRecoveryPublicKey)) {
    throw 'An offline import build requires -RecoveryLite, a separate -OutputName and no snapshot key.'
}
if ($UsbRecoveryPublicKey -and (-not $Recovery -or -not $OutputName)) {
    throw 'USB diagnostics require a recovery build with a distinct output name.'
}
$apkName = if ($OutputName) { $OutputName } elseif ($RecoveryLite) { "Singula-rescue-lite.apk" } elseif ($Recovery) { "Singula-$version-recovery.apk" } else { "Singula-$version.apk" }
$android = Join-Path $root 'android'
$build = Join-Path $root 'build'
$env:JAVA_HOME = $Jdk
$env:Path = "$Jdk\bin;$env:Path"
$staging = Join-Path ([System.IO.Path]::GetTempPath()) "deepseek-apk-$([Guid]::NewGuid().ToString('N'))"

function Invoke-BuildTool {
    param([string] $Executable, [string[]] $Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Executable exited with code $LASTEXITCODE"
    }
}

Push-Location $root
try {
    New-Item -ItemType Directory -Path $build -Force | Out-Null
    & (Join-Path $PSScriptRoot 'prepare-ocr.ps1')
    & (Join-Path $PSScriptRoot 'prepare-ssh.ps1')
    $ocr = Join-Path $build 'ocr'
    $ssh = Join-Path $build 'ssh'
    $assets = Join-Path $staging 'assets'
    $classes = Join-Path $staging 'classes'
    $dex = Join-Path $staging 'dex'
    New-Item -ItemType Directory -Path $assets, $classes, $dex -Force | Out-Null
    $web = Join-Path $assets 'web'
    Invoke-BuildTool 'pnpm.cmd' @('build')
    Copy-Item -LiteralPath (Join-Path $root 'dist') -Destination $web -Recurse
    $libraryRoot = Join-Path $ocr 'extracted'
    $libraryDirs = @()
    if (-not $RecoveryLite) { $libraryDirs = @(Get-ChildItem -LiteralPath $libraryRoot -Directory) }
    foreach ($library in $libraryDirs) {
        $libraryAssets = Join-Path $library.FullName 'assets'
        if (-not (Test-Path -LiteralPath $libraryAssets)) { continue }
        foreach ($file in Get-ChildItem -LiteralPath $libraryAssets -Recurse -File) {
            $relative = [IO.Path]::GetRelativePath($libraryAssets, $file.FullName)
            $target = Join-Path $assets $relative
            New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
            Copy-Item -LiteralPath $file.FullName -Destination $target -Force
        }
    }
    $licenseAssets = Join-Path $assets 'ocr'
    New-Item -ItemType Directory -Path $licenseAssets -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $root 'THIRD_PARTY_NOTICES.md') -Destination $licenseAssets
    Copy-Item -LiteralPath (Join-Path $android 'ocr-licenses') -Destination $licenseAssets -Recurse
    $sshLicenseAssets = Join-Path $assets 'ssh'
    Copy-Item -LiteralPath (Join-Path $android 'ssh-licenses') -Destination $sshLicenseAssets -Recurse
    foreach ($library in $libraryDirs) {
        foreach ($name in 'third_party_licenses.txt', 'third_party_licenses.json') {
            $license = Join-Path $library.FullName $name
            if (Test-Path -LiteralPath $license) {
                Copy-Item -LiteralPath $license -Destination (Join-Path $licenseAssets ($library.Name + '-' + $name))
            }
        }
    }
    # Keep the Windows resource tools, their working directory, and their arguments
    # off the non-ASCII project path.
    Copy-Item -LiteralPath "$android\res", "$android\AndroidManifest.xml", $AndroidJar -Destination $staging -Recurse
    Copy-Item -LiteralPath "$BuildTools\aapt2.exe", "$BuildTools\zipalign.exe" -Destination $staging
    $platformName = Split-Path $AndroidJar -Leaf
    $platform = Join-Path $staging $platformName

    # This project has no Gradle manifest merger. Merge the components ML Kit uses
    # for registrar discovery, and the one GMS version resource its manifest needs.
    $manifestPath = Join-Path $staging 'AndroidManifest.xml'
    [xml] $manifestXml = Get-Content -LiteralPath $manifestPath -Raw
    $packageName = $manifestXml.manifest.package
    $application = $manifestXml.manifest.application
    $sourceRoots = @((Join-Path $android 'src'))
    if ($Recovery) {
        # Only the one-off recovery build boots into the native snapshot screen.
        # No chat page or background job should open WebView before preservation.
        if (-not (Test-Path -LiteralPath (Join-Path $build 'debug.keystore'))) {
            throw 'The existing APK signing key is required for an in-place recovery build.'
        }
        $recoveryRoot = Join-Path $android 'recovery'
        $sourceRoots += Join-Path $recoveryRoot 'src'
        Copy-Item -LiteralPath (Join-Path $recoveryRoot 'scan.js') -Destination $assets
        foreach ($locale in 'values', 'values-zh') {
            Copy-Item -LiteralPath (Join-Path $recoveryRoot "res/$locale/recovery.xml") -Destination (Join-Path $staging "res/$locale")
        }
        $ns = 'http://schemas.android.com/apk/res/android'
        $main = $application.activity
        $entry = $main.CloneNode($true)
        $entry.SetAttribute('name', $ns, '.RecoveryActivity') | Out-Null
        $main.SetAttribute('exported', $ns, 'false') | Out-Null
        [void] $main.RemoveChild($main.'intent-filter')
        [void] $application.AppendChild($entry)
        if ($UsbRecoveryPublicKey) {
            $sourceRoots += Join-Path $recoveryRoot 'usb'
            Copy-Item -LiteralPath $UsbRecoveryPublicKey -Destination (Join-Path $assets 'recipient.der')
            $usb = $manifestXml.CreateElement('activity')
            $usb.SetAttribute('name', $ns, '.UsbSnapshotActivity') | Out-Null
            $usb.SetAttribute('exported', $ns, 'true') | Out-Null
            $usb.SetAttribute('permission', $ns, 'android.permission.DUMP') | Out-Null
            [void] $application.AppendChild($usb)
        }
        if ($UsbRestoreWork) {
            $sourceRoots += Join-Path $recoveryRoot 'restore'
            Copy-Item -LiteralPath (Join-Path $UsbRestoreWork 'import-web/restore.js') -Destination $assets
            Copy-Item -LiteralPath (Join-Path $UsbRestoreWork 'import-plan.json') -Destination $assets
            $restore = $manifestXml.CreateElement('activity')
            $restore.SetAttribute('name', $ns, '.UsbRestoreActivity') | Out-Null
            $restore.SetAttribute('exported', $ns, 'true') | Out-Null
            $restore.SetAttribute('permission', $ns, 'android.permission.DUMP') | Out-Null
            $restore.SetAttribute('configChanges', $ns, 'keyboardHidden|orientation|screenSize|uiMode') | Out-Null
            [void] $application.AppendChild($restore)
        }
        foreach ($component in @($application.service) + @($application.receiver)) {
            if ($component.GetAttribute('name', $ns) -in '.HeartbeatJob', '.HeartbeatClockReceiver') {
                $component.SetAttribute('enabled', $ns, 'false') | Out-Null
            }
        }
    }
    foreach ($library in $libraryDirs) {
        $libraryManifest = Join-Path $library.FullName 'AndroidManifest.xml'
        if (-not (Test-Path -LiteralPath $libraryManifest)) { continue }
        [xml] $libraryXml = Get-Content -LiteralPath $libraryManifest -Raw
        # AndroidX UI/startup components are unrelated to the OCR engine and may
        # expect library resources that this lightweight build does not package.
        if ($libraryXml.manifest.package -like 'androidx.*') { continue }
        foreach ($node in @($libraryXml.manifest.application.ChildNodes | Where-Object { $_.NodeType -eq 'Element' })) {
            $node.InnerXml = $node.InnerXml.Replace('${applicationId}', $packageName)
            $name = $node.GetAttribute('name', 'http://schemas.android.com/apk/res/android')
            $existing = @($application.ChildNodes | Where-Object {
                $_.NodeType -eq 'Element' -and $_.LocalName -eq $node.LocalName -and
                    $_.GetAttribute('name', 'http://schemas.android.com/apk/res/android') -eq $name
            })
            if ($node.LocalName -ne 'meta-data' -and $name -and $existing.Count) {
                foreach ($child in @($node.ChildNodes | Where-Object { $_.NodeType -eq 'Element' })) {
                    $childName = $child.GetAttribute('name', 'http://schemas.android.com/apk/res/android')
                    $duplicate = @($existing[0].ChildNodes | Where-Object {
                        $_.NodeType -eq 'Element' -and $_.LocalName -eq $child.LocalName -and
                            $_.GetAttribute('name', 'http://schemas.android.com/apk/res/android') -eq $childName
                    })
                    if (-not $duplicate.Count) { [void] $existing[0].AppendChild($manifestXml.ImportNode($child, $true)) }
                }
            } elseif ($node.LocalName -eq 'meta-data' -and @($application.ChildNodes | Where-Object {
                    $_.LocalName -eq 'meta-data' -and $_.GetAttribute('name', 'http://schemas.android.com/apk/res/android') -eq $name
                }).Count) {
                continue
            } else {
                [void] $application.AppendChild($manifestXml.ImportNode($node, $true))
            }
        }
    }
    $manifestXml.Save($manifestPath)
    $valuesDir = Join-Path $staging 'res/values'
    New-Item -ItemType Directory -Path $valuesDir -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $valuesDir 'ocr_mlkit.xml'),
        '<?xml version="1.0" encoding="utf-8"?><resources><integer name="google_play_services_version">12451000</integer></resources>')

    $libraryJars = @($libraryDirs | ForEach-Object {
        $classesJar = Join-Path $_.FullName 'classes.jar'
        if (Test-Path -LiteralPath $classesJar) { $classesJar }
        $nestedLibs = Join-Path $_.FullName 'libs'
        if (Test-Path -LiteralPath $nestedLibs) { Get-ChildItem -LiteralPath $nestedLibs -File -Filter '*.jar' | ForEach-Object FullName }
    })
    # The Code transport still needs OkHttp and the Kotlin standard library.
    $libraryJars += @(Get-ChildItem -LiteralPath $ocr -File -Filter '*.jar' |
        Where-Object { -not $RecoveryLite -or $_.Name -like 'kotlin-stdlib*.jar' -or $_.Name -like 'annotations-*.jar' } |
        ForEach-Object FullName)
    $libraryJars += @(Get-ChildItem -LiteralPath $ssh -File -Filter '*.jar' | ForEach-Object FullName)

    $aapt2 = Join-Path $staging 'aapt2.exe'
    $generated = Join-Path $staging 'generated'
    $unsigned = Join-Path $staging 'unsigned.apk'
    $aligned = Join-Path $staging 'aligned.apk'
    $output = Join-Path $staging $apkName
    Push-Location $staging
    try {
        Invoke-BuildTool $aapt2 @('compile', '--dir', 'res', '-o', 'resources.zip')
        Invoke-BuildTool $aapt2 @('link', '-I', $platformName, '--manifest', 'AndroidManifest.xml',
            '--java', 'generated', '-o', 'unsigned.apk', 'resources.zip')
    } finally {
        Pop-Location
    }

    $sources = @(Get-ChildItem -LiteralPath ($sourceRoots + $generated) -Recurse -File -Filter '*.java' |
        ForEach-Object FullName)
    if ($RecoveryLite) {
        $sources = @($sources | Where-Object { [IO.Path]::GetFileName($_) -ne 'ScreenObserver.java' })
        $sources += Join-Path $recoveryRoot 'lite/ScreenObserver.java'
    }
    Invoke-BuildTool "$Jdk\bin\javac.exe" (@('--release', '8', '-encoding', 'UTF-8',
        '-classpath', ((@($platform) + $libraryJars) -join ';'), '-d', $classes) + $sources)
    $classFiles = @(Get-ChildItem -LiteralPath $classes -Recurse -File -Filter '*.class' |
        ForEach-Object FullName)
    Invoke-BuildTool "$Jdk\bin\java.exe" (@('-cp', "$BuildTools\lib\d8.jar",
        'com.android.tools.r8.D8', '--min-api', '26', '--lib', $platform, '--output', $dex) + $libraryJars + $classFiles)

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::Open($unsigned, 'Update')
    try {
        foreach ($dexFile in Get-ChildItem -LiteralPath $dex -File -Filter 'classes*.dex' | Sort-Object Name) {
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, $dexFile.FullName, $dexFile.Name) | Out-Null
        }
        foreach ($library in $libraryDirs) {
            $jniRoot = Join-Path $library.FullName 'jni'
            if (-not (Test-Path -LiteralPath $jniRoot)) { continue }
            foreach ($native in Get-ChildItem -LiteralPath $jniRoot -Recurse -File -Filter '*.so') {
                $name = 'lib/' + [IO.Path]::GetRelativePath($jniRoot, $native.FullName).Replace('\', '/')
                [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $native.FullName, $name) | Out-Null
            }
        }
        foreach ($file in Get-ChildItem -LiteralPath $assets -Recurse -File) {
            $name = [System.IO.Path]::GetRelativePath($staging, $file.FullName).Replace('\', '/')
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, $file.FullName, $name) | Out-Null
        }
    } finally {
        $archive.Dispose()
    }
    Push-Location $staging
    try {
        Invoke-BuildTool "$staging\zipalign.exe" @('-f', '4', 'unsigned.apk', 'aligned.apk')
    } finally {
        Pop-Location
    }

    $key = Join-Path $build 'debug.keystore'
    if (-not (Test-Path -LiteralPath $key)) {
        Invoke-BuildTool "$Jdk\bin\keytool.exe" @('-genkeypair', '-keystore', $key, '-storepass', 'android',
            '-keypass', 'android', '-alias', 'androiddebugkey', '-keyalg', 'RSA', '-keysize', '2048',
            '-validity', '10000', '-dname', 'CN=Android Debug,O=Android,C=US')
    }
    $signer = Join-Path $BuildTools 'lib\apksigner.jar'
    Invoke-BuildTool "$Jdk\bin\java.exe" @('-jar', $signer, 'sign', '--ks', $key,
        '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--out', $output, $aligned)
    Invoke-BuildTool "$Jdk\bin\java.exe" @('-jar', $signer, 'verify', '--verbose', $output)
    Copy-Item -LiteralPath $output -Destination $build -Force
    Get-Item -LiteralPath (Join-Path $build $apkName)
} finally {
    Pop-Location
    if (Test-Path -LiteralPath $staging) {
        $temp = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
        $resolved = (Resolve-Path -LiteralPath $staging).Path
        if ($resolved.StartsWith($temp, [System.StringComparison]::OrdinalIgnoreCase) -and
                (Split-Path $resolved -Leaf) -match '^deepseek-apk-[a-f0-9]{32}$') {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
