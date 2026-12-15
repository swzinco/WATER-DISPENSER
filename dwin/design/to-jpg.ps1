# Exports out\backgrounds\*.bmp as out\backgrounds_jpg\*.jpg for DWIN tools that want JPG.
# Each file gets the highest JPEG quality (100 down to 60) that keeps it under $maxKB.
#   powershell -ExecutionPolicy Bypass -File dwin\design\to-jpg.ps1
param([int]$maxKB = 250)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $here 'out\backgrounds'
$dst = Join-Path $here 'out\backgrounds_jpg'
New-Item -ItemType Directory -Force $dst | Out-Null
Get-ChildItem $dst -Filter *.jpg | Remove-Item
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
foreach ($f in Get-ChildItem $src -Filter *.bmp | Sort-Object Name) {
  $img = [System.Drawing.Image]::FromFile($f.FullName)
  try {
    $out = Join-Path $dst ($f.BaseName + '.jpg')
    for ($q = 100; $q -ge 60; $q -= 2) {
      $p = New-Object System.Drawing.Imaging.EncoderParameters 1
      $p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]$q)
      $img.Save($out, $codec, $p)
      $kb = (Get-Item $out).Length / 1KB
      if ($kb -lt $maxKB) { break }
    }
    if ($kb -ge $maxKB) { throw "$($f.Name): still $([math]::Round($kb)) KB at quality 60" }
    '{0,-24} quality {1,3}  {2,6:N1} KB  {3}x{4}' -f ($f.BaseName + '.jpg'), $q, $kb, $img.Width, $img.Height
  } finally { $img.Dispose() }
}
