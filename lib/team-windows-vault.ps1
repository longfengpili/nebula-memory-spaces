$ErrorActionPreference = 'Stop'
try {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class NebulaVault {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Credential {
        public uint Flags, Type;
        public string TargetName, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint BlobSize;
        public IntPtr Blob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias, UserName;
    }

    [DllImport("advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
    [DllImport("advapi32.dll", EntryPoint="CredWriteW", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CredWrite(ref Credential credential, uint flags);
    [DllImport("advapi32.dll")]
    static extern void CredFree(IntPtr credential);

    public static string Read(string target) {
        IntPtr pointer;
        if (!CredRead(target, 1, 0, out pointer)) {
            int code = Marshal.GetLastWin32Error();
            if (code == 1168) return null;
            throw new Win32Exception(code);
        }
        try {
            Credential value = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
            byte[] bytes = new byte[value.BlobSize];
            Marshal.Copy(value.Blob, bytes, 0, bytes.Length);
            try { return Encoding.UTF8.GetString(bytes); }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        } finally { CredFree(pointer); }
    }

    public static void Write(string target, string token) {
        byte[] bytes = Encoding.UTF8.GetBytes(token);
        GCHandle pin = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        try {
            Credential value = new Credential();
            value.Type = 1;
            value.TargetName = target;
            value.UserName = "NebulaMemory";
            value.Persist = 2;
            value.BlobSize = (uint)bytes.Length;
            value.Blob = pin.AddrOfPinnedObject();
            if (!CredWrite(ref value, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
        } finally {
            Array.Clear(bytes, 0, bytes.Length);
            pin.Free();
        }
    }
}
'@
    $inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if ($inputData.target -notmatch '^NebulaMemory/(data-agent|mcp|api)/[0-9a-f]{64}$') { throw 'target' }
    if ($inputData.operation -eq 'write') {
        [NebulaVault]::Write($inputData.target, $inputData.token)
        [Console]::Out.Write('{}')
    } elseif ($inputData.operation -eq 'read') {
        $token = [NebulaVault]::Read($inputData.target)
        [Console]::Out.Write((ConvertTo-Json -Compress -InputObject @{token=$token}))
    } else { throw 'operation' }
} catch {
    [Console]::Error.Write('Windows Credential Manager unavailable')
    exit 1
}
