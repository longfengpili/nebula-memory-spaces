using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class NebulaOwnerPipe {
    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes {
        public int length;
        public IntPtr descriptor;
        public int inherit;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern SafePipeHandle CreateNamedPipe(string name, uint openMode, uint mode,
        uint instances, uint outSize, uint inSize, uint timeout, ref SecurityAttributes security);

    public static void Run(string name, string directory, int parentId) {
        var parent = Process.GetProcessById(parentId);
        var watch = new Thread(() => { parent.WaitForExit(); Environment.Exit(0); });
        watch.IsBackground = true;
        watch.Start();
        var sid = WindowsIdentity.GetCurrent().User;
        var acl = new DirectorySecurity();
        acl.SetOwner(sid);
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
            PropagationFlags.None, AccessControlType.Allow));
        Directory.CreateDirectory(directory, acl);
        var current = Directory.GetAccessControl(directory);
        if ((File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0 ||
            !sid.Equals(current.GetOwner(typeof(SecurityIdentifier))) ||
            !current.AreAccessRulesProtected) throw new UnauthorizedAccessException("Private directory required");
        foreach (FileSystemAccessRule rule in current.GetAccessRules(true,true,typeof(SecurityIdentifier)))
            if (!sid.Equals(rule.IdentityReference)) throw new UnauthorizedAccessException("Private ACL required");

        var pipeAcl = new PipeSecurity();
        pipeAcl.SetOwner(sid);
        pipeAcl.SetAccessRuleProtection(true, false);
        pipeAcl.AddAccessRule(new PipeAccessRule(sid, PipeAccessRights.FullControl, AccessControlType.Allow));
        var bytes = pipeAcl.GetSecurityDescriptorBinaryForm();
        var pin = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        SafePipeHandle handle;
        try {
            var sa = new SecurityAttributes {length=Marshal.SizeOf(typeof(SecurityAttributes)), descriptor=pin.AddrOfPinnedObject()};
            // FIRST_PIPE_INSTANCE prevents adoption of an existing name. REJECT_REMOTE_CLIENTS applies in the kernel.
            handle = CreateNamedPipe(name, 3 | 0x80000, 8, 1, 65536, 65536, 0, ref sa);
            if (handle.IsInvalid) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        } finally { pin.Free(); }
        var utf8 = new UTF8Encoding(false, true);
        Console.InputEncoding = utf8;
        Console.OutputEncoding = utf8;
        using (var pipe = new NamedPipeServerStream(PipeDirection.InOut, false, false, handle)) {
            Console.WriteLine("READY");
            while (true) {
                pipe.WaitForConnection();
                try {
                    using (var reader = new StreamReader(pipe, utf8, false, 8192, true))
                    using (var writer = new StreamWriter(pipe, utf8, 8192, true)) {
                        writer.NewLine = "\n";
                        for (var step = 0; step < 2; step++) {
                            var line = reader.ReadLine();
                            if (line == null || line.Length > 20*1024*1024) break;
                            Console.WriteLine(line);
                            var response = Console.ReadLine();
                            if (response == null) return;
                            writer.WriteLine(response);
                            writer.Flush();
                            pipe.WaitForPipeDrain();
                        }
                    }
                } catch (IOException) {
                    // The local tool can disconnect between handshake and request.
                } finally {
                    Console.WriteLine("DISCONNECT");
                    pipe.Disconnect();
                }
            }
        }
    }
}
