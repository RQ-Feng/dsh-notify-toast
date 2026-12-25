# Register a Start Menu shortcut that carries the notification AUMID.
# Windows shows the shortcut's icon in the toast header for unpackaged apps.
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$jump = Join-Path $here 'jump.vbs'
$icon = Join-Path $here 'icon.ico'
$aumid = 'DSH.NotifyToast'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class ToastShortcut {
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    void GetCount(out uint count);
    void GetAt(uint index, out PROPERTYKEY key);
    void GetValue(ref PROPERTYKEY key, [Out] PROPVARIANT[] value);
    void SetValue(ref PROPERTYKEY key, ref PROPVARIANT value);
    void Commit();
  }

  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  public struct PROPERTYKEY { public Guid fmtid; public uint pid; }

  [StructLayout(LayoutKind.Explicit)]
  public struct PROPVARIANT {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pointerValue;
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHGetPropertyStoreFromParsingName(string path, IntPtr pbc, int flags, ref Guid riid, out IPropertyStore store);

  public static void SetAppUserModelId(string shortcut, string aumid) {
    Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    IPropertyStore store;
    int hr = SHGetPropertyStoreFromParsingName(shortcut, IntPtr.Zero, 2, ref iid, out store);
    if (hr != 0) throw new COMException("SHGetPropertyStoreFromParsingName", hr);
    PROPERTYKEY key = new PROPERTYKEY();
    key.fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    key.pid = 5;
    PROPVARIANT pv = new PROPVARIANT();
    pv.vt = 31;
    pv.pointerValue = Marshal.StringToCoTaskMemUni(aumid);
    store.SetValue(ref key, ref pv);
    store.Commit();
    Marshal.FreeCoTaskMem(pv.pointerValue);
  }
}
'@

$folder = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$lnk = Join-Path $folder 'Deepseek Harness Toast.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($lnk)
$shortcut.TargetPath = (Join-Path $env:SystemRoot 'System32\wscript.exe')
$shortcut.Arguments = '"' + $jump + '" "%1"'
$shortcut.WorkingDirectory = $root
$shortcut.IconLocation = $icon
$shortcut.Description = 'Deepseek Harness notification host'
$shortcut.Save()

[ToastShortcut]::SetAppUserModelId($lnk, $aumid)

$key = 'HKCU:\Software\Classes\AppUserModelId\' + $aumid
if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
New-ItemProperty -Path $key -Name 'DisplayName' -Value 'Deepseek Harness' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $key -Name 'IconUri' -Value $icon -PropertyType String -Force | Out-Null

Write-Output ('registered ' + $lnk)
