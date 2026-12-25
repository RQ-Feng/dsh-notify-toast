# Long-lived toast worker.
#
# Spawning powershell.exe per notification costs 3.5-4.5 s on this machine
# (process start + WinRT projection load), which is why notifications felt
# late. This worker starts once with the DSH host, keeps the WinRT types
# loaded, and polls a spool directory: the host drops a JSON file in and the
# toast appears within one poll interval (~80 ms) instead of seconds.
param(
  [Parameter(Mandatory = $true)][string]$QueueDir,
  [int]$PollMs = 80,
  [int]$IdleExitSeconds = 900
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$icon = Join-Path $here 'icon.png'
$appId = 'DSH.NotifyToast'
$displayName = 'Deepseek Harness'
$alivePath = Join-Path $QueueDir 'alive'

# Pay the expensive setup exactly once.
try {
  $key = 'HKCU:\Software\Classes\AppUserModelId\' + $appId
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  New-ItemProperty -Path $key -Name 'DisplayName' -Value $displayName -PropertyType String -Force | Out-Null
  New-ItemProperty -Path $key -Name 'IconUri' -Value $icon -PropertyType String -Force | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
} catch {
  # Nothing can be shown without the WinRT projection; leave a marker so the
  # host stops waiting for this worker and falls back to per-toast spawning.
  Set-Content -Path (Join-Path $QueueDir 'failed') -Value $_.Exception.Message -Encoding UTF8
  exit 1
}

$log = Join-Path $QueueDir 'worker.log'
Set-Content -Path $log -Value ('ready ' + (Get-Date -Format 'HH:mm:ss.fff')) -Encoding UTF8

$lastWork = Get-Date
while ($true) {
  $files = @(Get-ChildItem -Path $QueueDir -Filter '*.json' -File -ErrorAction SilentlyContinue | Sort-Object Name)
  if ($files.Count -eq 0) {
    Start-Sleep -Milliseconds $PollMs
    if (((Get-Date) - $lastWork).TotalSeconds -gt $IdleExitSeconds) { break }
    continue
  }

  foreach ($file in $files) {
    $lastWork = Get-Date
    try {
      $payload = Get-Content -Path $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
      $queuedAt = [long]$payload.queuedAt
      $body = [string]$payload.body
      $id = [string]$payload.id
      $texts = ''
      foreach ($line in ($body -split "`n")) {
        $texts += '<text>' + [System.Security.SecurityElement]::Escape($line) + '</text>'
      }
      $activation = ''
      if ($id -ne '') {
        $launch = 'dshnotify:open?id=' + [System.Security.SecurityElement]::Escape($id)
        $activation = ' activationType="protocol" launch="' + $launch + '"'
      }
      $xml = '<toast' + $activation + '><visual><binding template="ToastGeneric">' + $texts + '</binding></visual><audio silent="true"/></toast>'
      $doc = New-Object Windows.Data.Xml.Dom.XmlDocument
      $doc.LoadXml($xml)
      $toast = New-Object Windows.UI.Notifications.ToastNotification $doc
      $notifier.Show($toast)
      $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      Add-Content -Path $log -Value ("shown age=" + ($now - $queuedAt) + "ms " + (Get-Date -Format 'HH:mm:ss.fff')) -Encoding UTF8
    } catch {
      Add-Content -Path $log -Value ("error " + $_.Exception.Message) -Encoding UTF8
    }
    Remove-Item -Path $file.FullName -Force -ErrorAction SilentlyContinue
  }
}
