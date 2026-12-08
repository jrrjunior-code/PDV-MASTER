param([switch]$UseExistingBuilder)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$root = (Resolve-Path -LiteralPath (Join-Path $source '..')).Path
$signing = Join-Path $source '.signing'
$output = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $signing, $output | Out-Null

if (-not $UseExistingBuilder) {
    docker build -t pdv-android-builder $source
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
docker run --rm --network none --mount "type=bind,source=$source,target=/src,readonly" --mount "type=bind,source=$signing,target=/signing" --mount "type=bind,source=$output,target=/out" pdv-android-builder
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Get-FileHash -LiteralPath (Join-Path $output 'PDV-Master-Android.apk') -Algorithm SHA256
