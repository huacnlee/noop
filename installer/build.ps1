# Makes the installer of Noop with the latest NSH Setup, then installs and removes it (unless -SkipTest).
#   installer/build.ps1 -Folder out/Noop -Version 1.2.3 -Output dist/noop-windows-x86_64-setup.exe
param(
    [Parameter(Mandatory)][string] $Folder,
    [Parameter(Mandatory)][string] $Version,
    [Parameter(Mandatory)][string] $Output,
    # Installs Noop for this user, and removes it again.
    [switch] $SkipTest
)
$ErrorActionPreference = 'Stop'

# native-shell/setup-nsh puts it in PATH. Elsewhere its own script installs it: the ISCC in PATH may be Inno Setup's.
$compiler = (Get-Command ISCC.exe -All -ErrorAction SilentlyContinue).Source |
    Where-Object { $_ -like '*\nsh-setup\*' } | Select-Object -First 1
if (-not $compiler) {
    # In a scope of its own, since it has a parameter $Version too.
    & ([scriptblock]::Create((Invoke-RestMethod https://huacnlee.github.io/nsh-setup/install.ps1)))
    $compiler = Join-Path $env:LOCALAPPDATA 'Programs\nsh-setup\ISCC.exe'
}
Write-Host "Compiling with $compiler"

$Folder = (Resolve-Path -LiteralPath $Folder).Path
$Output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
$fileVersion = $Version -replace '[-+].*'
& $compiler /Q "/DFolder=$Folder" "/DVersion=$Version" "/DFileVersion=$fileVersion" `
    "/O$(Split-Path -Parent $Output)" "/F$([IO.Path]::GetFileNameWithoutExtension($Output))" (Join-Path $PSScriptRoot 'setup.iss')
if ($LASTEXITCODE -ne 0) { throw "The installer does not compile (exit code $LASTEXITCODE)." }
Get-Item -LiteralPath $Output
if ($SkipTest) { return }

$installed = Join-Path $env:LOCALAPPDATA 'Programs\Noop'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Noop.lnk'
$entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\dev.noop.app_is1'
function Invoke-Setup([string] $Program, [string] $Log) {
    $process = Start-Process -FilePath $Program -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$Log`"" -PassThru -Wait
    if ($process.ExitCode -ne 0) {
        Get-Content -LiteralPath $Log -Tail 60
        throw "$Program ended with exit code $($process.ExitCode)."
    }
}
# Its window opens: a silent installation does not tell.
$setup = Start-Process -FilePath $Output -PassThru
$window = $null
for ($wait = 0; -not $window -and $wait -lt 60; $wait++) {
    Start-Sleep -Seconds 1
    $window = Get-Process | Where-Object { $_.MainWindowTitle -like 'Setup*Noop*' } | Select-Object -First 1
}
if ($window) { Write-Host "Opened the window '$($window.MainWindowTitle)'."; $window | Stop-Process -Force }
$setup | Stop-Process -Force -ErrorAction SilentlyContinue
if (-not $window) { throw 'Setup shows no window.' }

$log = Join-Path ([IO.Path]::GetTempPath()) 'noop-setup.log'
Invoke-Setup $Output $log
foreach ($file in Get-ChildItem -LiteralPath $Folder -Recurse -File) {
    $copy = Join-Path $installed $file.FullName.Substring($Folder.Length + 1)
    if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) { throw "$copy differs." }
}
if (-not (Test-Path -LiteralPath $shortcut)) { throw "$shortcut is missing." }
if ((Get-ItemProperty -LiteralPath $entry).DisplayVersion -ne $Version) { throw 'Installed apps shows another version.' }

Invoke-Setup (Join-Path $installed 'unins000.exe') $log
foreach ($left in $installed, $shortcut, $entry) {
    if (Test-Path -LiteralPath $left) {
        Get-ChildItem -LiteralPath $left -Recurse -ErrorAction SilentlyContinue | Out-String | Write-Host
        throw "The uninstaller left $left."
    }
}
Write-Host "Installed and removed Noop $Version."
