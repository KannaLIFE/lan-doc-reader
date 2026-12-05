# 修复防火墙：放行文档阅读器的端口
# 用法：右键本文件 → 使用 PowerShell 运行（或：右键开始菜单 → Windows PowerShell(管理员) → 粘贴 & "本文件路径"）
$ErrorActionPreference = 'Stop'

$settings = Get-Content "$env:APPDATA\doc-reader\data\settings.json" -Raw | ConvertFrom-Json
$ports = @($settings.app.port)
if ($settings.web.enabled) { $ports += $settings.web.port }

foreach ($p in $ports) {
    netsh advfirewall firewall delete rule name="文档阅读器-$p" 2>$null | Out-Null
    netsh advfirewall firewall add rule name="文档阅读器-$p" dir=in action=allow protocol=TCP localport=$p | Out-Null
}

$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } | Select-Object -First 1 -ExpandProperty IPAddress)

Write-Host ""
Write-Host "已放行端口：$($ports -join ', ')"
Write-Host "手机访问：http://${ip}:$($settings.app.port)"
Write-Host ""
