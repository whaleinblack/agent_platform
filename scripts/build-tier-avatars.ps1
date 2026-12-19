# Crops the tier pictures (docs/avatar-tiers.md) into public/avatars/{family}-t{1..5}.jpg: head and shoulders, 128 x 128.
#   powershell -ExecutionPolicy Bypass -File scripts\build-tier-avatars.ps1 -Source I:\OneDrive\Git\avatar-tiers
# The pictures are adaptations of community characters under CC BY-NC-SA 4.0; see public/avatars/NOTICE.md.
param([Parameter(Mandatory)][string]$Source, [string[]]$Families = @('claude', 'gpt', 'gemini', 'deepseek', 'muse', 'qwen', 'kimi', 'grok'))
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$out = Join-Path (Split-Path $PSScriptRoot) 'public\avatars'
$jpeg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
$quality = New-Object System.Drawing.Imaging.EncoderParameters 1
$quality.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 90L
foreach ($family in $Families) {
  foreach ($tier in 1..5) {
    $file = Join-Path $Source "$family-t$tier.png"
    $image = [System.Drawing.Image]::FromFile($file)
    try {
      # 90 % of the width from 8 % below the top: collar and shoulders show the tier, the head shows T5's crown.
      $side = [int]($image.Width * 0.9); $x = [int](($image.Width - $side) / 2); $y = [int]($image.Height * 0.08)
      $crop = New-Object System.Drawing.Bitmap 128, 128
      $g = [System.Drawing.Graphics]::FromImage($crop)
      $g.InterpolationMode = 'HighQualityBicubic'; $g.PixelOffsetMode = 'HighQuality'; $g.SmoothingMode = 'HighQuality'
      $g.DrawImage($image, (New-Object System.Drawing.Rectangle 0, 0, 128, 128), (New-Object System.Drawing.Rectangle $x, $y, $side, $side), 'Pixel')
      $g.Dispose()
      $crop.Save((Join-Path $out "$family-t$tier.jpg"), $jpeg, $quality); $crop.Dispose()
    } finally { $image.Dispose() }
  }
}
"Cropped $($Families.Count * 5) tier pictures into $out"
