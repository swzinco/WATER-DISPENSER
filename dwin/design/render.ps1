# Renders the DWIN screens from screens.html + spec.js with Microsoft Edge (headless).
#   powershell -ExecutionPolicy Bypass -File dwin\design\render.ps1
# Output (dwin\design\out):
#   backgrounds\NN_name.bmp  24-bit BMP, 1024x600, for DGUS (no live values)
#   preview\NN_name.png      with sample values
#   overlay\NN_name.png      preview + DGUS control outlines (see DWIN_LAYOUT.md)
#   icons\*.bmp              network icons (Variable icon on VP 0x1108) and the full progress bar
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $here 'out'
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path $edge)) { $edge = 'C:\Program Files\Google\Chrome\Application\chrome.exe' }
$profileDir = Join-Path $env:TEMP 'dwin-render-browser'
$page = ([Uri](Join-Path $here 'screens.html')).AbsoluteUri

foreach ($d in 'backgrounds', 'preview', 'overlay', 'icons') { New-Item -ItemType Directory -Force (Join-Path $out $d) | Out-Null }

function Shot([string]$query, [string]$png) {
  if (Test-Path $png) { Remove-Item $png }
  $ErrorActionPreference = 'Continue' # the browser logs harmless warnings to stderr
  & $edge --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 `
    --user-data-dir="$profileDir" --window-size=1024,600 --screenshot="$png" "$page$query" 2>$null | Out-Null
  for ($i = 0; $i -lt 50 -and -not (Test-Path $png); $i++) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path $png)) { throw "No screenshot for $query" }
}

function ToBmp24([string]$png, [string]$bmp, [int]$w = 0, [int]$h = 0) {
  $src = [System.Drawing.Bitmap]::FromFile($png)
  try {
    if ($w -eq 0) { $w = $src.Width; $h = $src.Height }
    $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
    $dst = $src.Clone($rect, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $dst.Save($bmp, [System.Drawing.Imaging.ImageFormat]::Bmp)
    $dst.Dispose()
  } finally { $src.Dispose() }
}

# Page ids and names come from spec.js (kept in step by hand: id -> name).
$pages = [ordered]@{ 0 = 'starting'; 1 = 'welcome'; 2 = 'choose'; 3 = 'qr_250'; 4 = 'qr_500'; 5 = 'qr_1000'; 6 = 'dispensing';
  7 = 'thank_you'; 8 = 'problem'; 9 = 'out_of_service'; 10 = 'service_login'; 11 = 'service' }

$tmp = Join-Path $out 'tmp.png'
foreach ($id in $pages.Keys) {
  $name = '{0:D2}_{1}' -f $id, $pages[$id]
  Shot "?p=$id&mode=bg" $tmp
  ToBmp24 $tmp (Join-Path $out "backgrounds\$name.bmp")
  Shot "?p=$id&mode=preview" (Join-Path $out "preview\$name.png")
  Shot "?p=$id&mode=overlay" (Join-Path $out "overlay\$name.png")
  Write-Host "page $name"
}

foreach ($n in 'net_0_offline', 'net_1', 'net_2', 'net_3', 'net_4') {
  Shot "?icon=$($n -replace '_offline','')" $tmp
  ToBmp24 $tmp (Join-Path $out "icons\$n.bmp") 56 40
}
Shot '?icon=bar_full' $tmp
ToBmp24 $tmp (Join-Path $out 'icons\bar_full.bmp') 800 56
Remove-Item $tmp
Write-Host "icons done -> $out"
