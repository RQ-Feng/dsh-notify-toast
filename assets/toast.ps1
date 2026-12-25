param(
  [Parameter(Mandatory = $true)][string]$BodyB64,
  [string]$Id = '',
  # Accepted for compatibility with older host builds; the toast body itself is
  # the click target now, so no action button text is rendered.
  [string]$ActionB64 = '',
  [string]$DisplayName = 'Deepseek Harness'
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$icon = Join-Path $here 'icon.png'
$iconUri = 'file:///' + ($icon -replace '\\', '/')

$appId = 'DSH.NotifyToast'
$key = 'HKCU:\Software\Classes\AppUserModelId\' + $appId
if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
New-ItemProperty -Path $key -Name 'DisplayName' -Value $DisplayName -PropertyType String -Force | Out-Null
New-ItemProperty -Path $key -Name 'IconUri' -Value $icon -PropertyType String -Force | Out-Null

[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null

$body = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($BodyB64))
$texts = ''
foreach ($line in ($body -split "`n")) {
  $texts += '<text>' + [System.Security.SecurityElement]::Escape($line) + '</text>'
}

# The whole toast is the click target: activationType="protocol" makes Windows
# launch the dshnotify: handler when the body is clicked, so no (localisable)
# action button is needed at all.
$activation = ''
if ($Id -ne '') {
  $launch = 'dshnotify:open?id=' + [System.Security.SecurityElement]::Escape($Id)
  $activation = ' activationType="protocol" launch="' + $launch + '"'
}

$xml = '<toast' + $activation + '><visual><binding template="ToastGeneric">' + $texts + '</binding></visual><audio silent="true"/></toast>'

$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml($xml)
$toast = New-Object Windows.UI.Notifications.ToastNotification $doc
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
Write-Output 'ok'
