$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

node --build-sea sea-config.json
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public static class IconPatcher {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);

    public static void SetExeIcon(string exePath, string icoPath) {
        byte[] ico = File.ReadAllBytes(icoPath);
        ushort count = BitConverter.ToUInt16(ico, 4);

        IntPtr hUpdate = BeginUpdateResourceW(exePath, false);
        if (hUpdate == IntPtr.Zero) throw new Exception("BeginUpdateResourceW failed: " + Marshal.GetLastWin32Error());

        byte[] grp = new byte[6 + 14 * count];
        BitConverter.GetBytes((ushort)0).CopyTo(grp, 0);
        BitConverter.GetBytes((ushort)1).CopyTo(grp, 2);
        BitConverter.GetBytes(count).CopyTo(grp, 4);

        for (int i = 0; i < count; i++) {
            int src = 6 + i * 16;
            int dst = 6 + i * 14;
            uint imgSize = BitConverter.ToUInt32(ico, src + 8);
            uint imgOff = BitConverter.ToUInt32(ico, src + 12);

            Array.Copy(ico, src, grp, dst, 12);
            ushort iconId = (ushort)(101 + i);
            BitConverter.GetBytes(iconId).CopyTo(grp, dst + 12);

            byte[] imgData = new byte[imgSize];
            Array.Copy(ico, imgOff, imgData, 0, imgSize);
            if (!UpdateResourceW(hUpdate, (IntPtr)3, (IntPtr)iconId, 1033, imgData, imgSize)) {
                int err = Marshal.GetLastWin32Error();
                EndUpdateResourceW(hUpdate, true);
                throw new Exception("UpdateResourceW RT_ICON failed: " + err);
            }
        }

        if (!UpdateResourceW(hUpdate, (IntPtr)14, (IntPtr)1, 1033, grp, (uint)grp.Length)) {
            int err = Marshal.GetLastWin32Error();
            EndUpdateResourceW(hUpdate, true);
            throw new Exception("UpdateResourceW RT_GROUP_ICON failed: " + err);
        }

        if (!EndUpdateResourceW(hUpdate, false)) {
            throw new Exception("EndUpdateResourceW failed: " + Marshal.GetLastWin32Error());
        }
    }
}
"@

$exePath = Join-Path $PSScriptRoot "dist\CamHeartRateOBS v1.0.exe"
$icoPath = Join-Path $PSScriptRoot "web\icon.ico"
[IconPatcher]::SetExeIcon($exePath, $icoPath)

node -e "
const fs = require('fs');
const p = 'dist/CamHeartRateOBS v1.0.exe';
const buf = fs.readFileSync(p);
const pe = buf.readUInt32LE(0x3C);
const opt = pe + 24;
buf.writeUInt16LE(2, opt + 68);
buf.writeUInt32LE(0, opt + 64);
fs.writeFileSync(p, buf);
console.log('Build + Icon + GUI Subsystem OK');
"
