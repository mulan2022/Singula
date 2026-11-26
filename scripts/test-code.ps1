param([Parameter(Mandatory)] [string] $Jdk)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$stage = Join-Path ([IO.Path]::GetTempPath()) ('dsh-code-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    $sources = @(
        "$root/android/src/local/deepseek/chat/SshConfig.java",
        "$root/android/src/local/deepseek/chat/DshRemoteBootstrap.java",
        "$PSScriptRoot/tests/SshConfigTest.java",
        "$PSScriptRoot/tests/DshRemoteBootstrapTest.java"
    )
    & "$Jdk/bin/javac.exe" --release 8 -encoding UTF-8 -d $stage @sources
    if ($LASTEXITCODE -ne 0) { throw 'SSH code test compilation failed' }
    & "$Jdk/bin/java.exe" -cp $stage local.deepseek.chat.SshConfigTest
    if ($LASTEXITCODE -ne 0) { throw 'SSH config tests failed' }
    & "$Jdk/bin/java.exe" -cp $stage local.deepseek.chat.DshRemoteBootstrapTest
    if ($LASTEXITCODE -ne 0) { throw 'DSH remote bootstrap tests failed' }
} finally {
    $resolved = (Resolve-Path -LiteralPath $stage).Path
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    if ($resolved.StartsWith($temp, [StringComparison]::OrdinalIgnoreCase) -and
            (Split-Path $resolved -Leaf) -match '^dsh-code-test-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
