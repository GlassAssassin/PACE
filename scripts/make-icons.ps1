# Makes the app's icons from the owner's logo (assets\brand\pace-logo.png):
#   apps\web\public\logo.png       the mark alone, on a clear background, for use inside the app
#   apps\web\public\icon-192.png   the mark on a white rounded tile, for the browser tab and the web manifest
#   apps\web\public\icon-512.png
#   apps\launcher\pace.ico         the same tile, for the desktop shortcut
# Run once after changing the logo: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\make-icons.ps1
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$logo = [System.Drawing.Image]::FromFile((Join-Path $root 'assets\brand\pace-logo.png'))
# Where the mark sits inside the 1254-pixel source image.
$mark = New-Object System.Drawing.Rectangle 284, 249, 709, 710

function New-Canvas([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.InterpolationMode = 'HighQualityBicubic'
  $g.PixelOffsetMode = 'HighQuality'
  $g.Clear([System.Drawing.Color]::Transparent)
  return $bmp, $g
}

# The mark alone.
function New-Mark([int]$size) {
  $bmp, $g = New-Canvas $size
  $g.DrawImage($logo, (New-Object System.Drawing.Rectangle 0, 0, $size, $size), $mark, [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  return $bmp
}

# The mark on a white tile with rounded corners.
function New-Tile([int]$size) {
  $bmp, $g = New-Canvas $size
  $r = 0.22 * $size; $d = 2 * $r
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, $d, $d, 180, 90)
  $path.AddArc($size - $d, 0, $d, $d, 270, 90)
  $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
  $path.AddArc(0, $size - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  $g.FillPath([System.Drawing.Brushes]::White, $path)
  $inner = [int](0.62 * $size); $pad = [int](($size - $inner) / 2)
  $g.DrawImage($logo, (New-Object System.Drawing.Rectangle $pad, $pad, $inner, $inner), $mark, [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  return $bmp
}

$bmp = New-Mark 256
$bmp.Save((Join-Path $root 'apps\web\public\logo.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

foreach ($size in 192, 512) {
  $bmp = New-Tile $size
  $bmp.Save((Join-Path $root "apps\web\public\icon-$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

# An .ico that embeds one 256-pixel PNG.
$bmp = New-Tile 256
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$png = $ms.ToArray()
$bmp.Dispose()
$ico = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $ico
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)          # header: reserved, type = icon, count
$w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0) # 256x256, no palette
$w.Write([uint16]1); $w.Write([uint16]32)                                # planes, bits per pixel
$w.Write([uint32]$png.Length); $w.Write([uint32]22)                      # size, offset
$w.Write($png)
[System.IO.File]::WriteAllBytes((Join-Path $root 'apps\launcher\pace.ico'), $ico.ToArray())
$logo.Dispose()
Write-Output 'Icons written.'
