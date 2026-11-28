# 生成插件图标（靛蓝圆角底 + 白色文本条 + 绿色状态点）
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$dir = Join-Path $PSScriptRoot 'icons'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

function New-Icon([int]$size, [string]$path) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)

  $pad = [Math]::Max(1, [Math]::Round($size * 0.05))
  $r = [Math]::Max(2, [Math]::Round($size * 0.22))
  $w = $size - 2 * $pad
  $rect = New-Object System.Drawing.Rectangle($pad, $pad, $w, $w)

  $bg = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = 2 * $r
  $bg.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
  $bg.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
  $bg.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
  $bg.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
  $bg.CloseFigure()

  $brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 79, 70, 229))
  $g.FillPath($brush, $bg)
  $brush.Dispose(); $bg.Dispose()

  $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  $barH = [Math]::Max(1, [Math]::Round($size * 0.07))
  $x1 = [Math]::Round($size * 0.24)
  $x2 = [Math]::Round($size * 0.62)
  $y1 = [Math]::Round($size * 0.32)
  $y2 = [Math]::Round($size * 0.47)
  $y3 = [Math]::Round($size * 0.62)
  $g.FillRectangle($white, $x1, $y1, $x2 - $x1, $barH)
  $g.FillRectangle($white, $x1, $y2, $x2 - $x1, $barH)
  $g.FillRectangle($white, $x1, $y3, $x2 - $x1, $barH)
  $white.Dispose()

  $dotR = [Math]::Max(1, [Math]::Round($size * 0.085))
  $green = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 34, 197, 94))
  $dx = $x2 + [Math]::Round($size * 0.05)
  $dy = $y1 + [int]($barH / 2) - $dotR
  $g.FillEllipse($green, $dx, $dy, 2 * $dotR, 2 * $dotR)
  $green.Dispose()

  $g.Dispose()
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

New-Icon 16  (Join-Path $dir 'icon16.png')
New-Icon 32  (Join-Path $dir 'icon32.png')
New-Icon 48  (Join-Path $dir 'icon48.png')
New-Icon 128 (Join-Path $dir 'icon128.png')
Write-Host 'icons done'
