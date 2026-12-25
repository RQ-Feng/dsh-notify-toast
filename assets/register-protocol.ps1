$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs = Join-Path $here 'jump.vbs'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$command = '"' + $wscript + '" "' + $vbs + '" "%1"'

$base = 'HKCU:\Software\Classes\dshnotify'
New-Item -Path $base -Force | Out-Null
New-ItemProperty -Path $base -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $base -Name 'FriendlyTypeName' -Value 'DSH notify' -PropertyType String -Force | Out-Null
New-Item -Path ($base + '\shell\open\command') -Force | Out-Null
Set-Item -Path ($base + '\shell\open\command') -Value $command

Write-Output ('registered ' + $command)
