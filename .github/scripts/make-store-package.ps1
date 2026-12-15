param([ValidateSet("x64", "arm64", "bundle")][string]$Arch, [string]$Target)
$ErrorActionPreference = "Stop"
$tools = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Directory |
  Where-Object { $_.Name -like '10.*' -and (Test-Path "$_\x64\makeappx.exe") } |
  Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (!$tools) { throw "Windows SDK MakeAppx is required" }
$makeappx = Join-Path $tools.FullName 'x64\makeappx.exe'
if ($Arch -eq "bundle") {
  foreach ($cpu in "x64","arm64") {
    if (!(Test-Path "packages/dataz-$cpu.msix")) { throw "Missing $cpu MSIX" }
  }
  $version = node --input-type=module -e "import {storeVersion} from './.github/scripts/store-package.mjs'; console.log(storeVersion(process.env.RELEASE_TAG))"
  if ($LASTEXITCODE) { throw "Invalid Store version" }
  & $makeappx bundle /d packages /p dataz.msixbundle /bv $version
} else {
  node .github/scripts/store-package.mjs $Arch "target/$Target/release/dataz.exe"
  if ($LASTEXITCODE) { throw "Failed to stage Store package" }
  & $makeappx pack /d layout /p "dataz-$Arch.msix"
}
if ($LASTEXITCODE) { throw "MakeAppx failed" }
