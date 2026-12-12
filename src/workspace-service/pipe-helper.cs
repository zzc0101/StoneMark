using System;
using System.IO;
using System.IO.Pipes;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using System.ComponentModel;

class StoneMarkPipe {
 static void Main(string[] args) {
  Console.InputEncoding=new UTF8Encoding(false); Console.OutputEncoding=new UTF8Encoding(false);
  if(args.Length==2 && args[0]=="--directory-identity") { try { Console.Out.WriteLine(GetDirectoryIdentity(args[1])); Console.Out.Flush(); } catch(Exception e) { Console.Error.WriteLine("读取目录身份失败："+e.Message); Environment.Exit(1); } return; }
  if(args.Length!=2 || !args[0].StartsWith(@"\\.\pipe\",StringComparison.OrdinalIgnoreCase)) { Console.Error.WriteLine("仅接受本机命名管道"); Environment.Exit(2); }
  try { Run(args[0],Int32.Parse(args[1])); } catch(Exception e) { Console.Error.WriteLine("命名管道服务失败："+e); Environment.Exit(1); }
 }
 [StructLayout(LayoutKind.Sequential)] struct FileIdInfo { public ulong VolumeSerialNumber; [MarshalAs(UnmanagedType.ByValArray, SizeConst=16)] public byte[] FileId; }
 const uint FILE_READ_ATTRIBUTES=0x80, FILE_SHARE_READ=1, FILE_SHARE_WRITE=2, FILE_SHARE_DELETE=4, OPEN_EXISTING=3;
 const uint FILE_FLAG_OPEN_REPARSE_POINT=0x00200000, FILE_FLAG_BACKUP_SEMANTICS=0x02000000;
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="CreateFileW")]
 static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll", SetLastError=true, EntryPoint="GetFileInformationByHandleEx")]
 static extern bool GetFileInformationByHandleEx(SafeFileHandle handle,int infoClass,out FileIdInfo info,uint size);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, EntryPoint="GetDriveTypeW")]
 static extern uint GetDriveType(string root);
 static string GetDirectoryIdentity(string input) {
  var extended=input!=null && input.StartsWith(@"\\?\",StringComparison.Ordinal);
  if(String.IsNullOrWhiteSpace(input) || input.IndexOf('/')>=0 || input.IndexOf('\0')>=0 || (!extended && input.StartsWith(@"\\",StringComparison.Ordinal)) || (extended && input.StartsWith(@"\\?\UNC\",StringComparison.OrdinalIgnoreCase))) throw new ArgumentException("需要规范化的本机盘符绝对目录路径");
  var drivePath=extended?input.Substring(4):input;
  if(drivePath.Length<3 || !((drivePath[0]>='A'&&drivePath[0]<='Z')||(drivePath[0]>='a'&&drivePath[0]<='z')) || drivePath[1]!=':' || drivePath[2]!='\\') throw new ArgumentException("需要规范化的本机盘符绝对目录路径");
  var trimmed=drivePath.Length>3?drivePath.TrimEnd('\\'):drivePath;
  if(trimmed.Length<3) throw new ArgumentException("目录路径格式无效");
  if(trimmed.Length>3) foreach(var part in trimmed.Substring(3).Split('\\')) if(part=="."||part==".."||part=="") throw new ArgumentException("目录路径不能包含父目录跳转或重复分隔符");
  var driveRoot=drivePath.Substring(0,3);
  var driveType=GetDriveType(driveRoot);
  if(driveType==1 || driveType==4) throw new IOException("不支持网络盘或无效盘符");
  var native=extended?input:@"\\?\"+input;
  using(var handle=CreateFile(native,FILE_READ_ATTRIBUTES,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,IntPtr.Zero,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OPEN_REPARSE_POINT,IntPtr.Zero)) {
   if(handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
   FileAttributeTagInfo tag;
   if(!GetFileInformationByHandleEx(handle,9,out tag,(uint)Marshal.SizeOf(typeof(FileAttributeTagInfo)))) throw new Win32Exception(Marshal.GetLastWin32Error());
   if((tag.FileAttributes&0x10)==0 || (tag.FileAttributes&0x400)!=0) throw new IOException("路径必须是非 reparse 的普通目录");
   var infoClass=18; FileIdInfo info;
   if(!GetFileInformationByHandleEx(handle,infoClass,out info,(uint)Marshal.SizeOf(typeof(FileIdInfo)))) throw new Win32Exception(Marshal.GetLastWin32Error());
   var id=new StringBuilder(32); foreach(byte b in info.FileId) id.Append(b.ToString("x2"));
   return "win32:"+info.VolumeSerialNumber.ToString("x16")+":"+id.ToString();
  }
 }
 [StructLayout(LayoutKind.Sequential)] struct FileAttributeTagInfo { public uint FileAttributes; public uint ReparseTag; }
 [DllImport("kernel32.dll", SetLastError=true, EntryPoint="GetFileInformationByHandleEx")]
 static extern bool GetFileInformationByHandleEx(SafeFileHandle handle,int infoClass,out FileAttributeTagInfo info,uint size);
 static void Run(string name,int parentPid) {
  var sid=WindowsIdentity.GetCurrent().User;
  if(sid==null) throw new Exception("无法读取当前用户 SID");
  var watcher=new Thread(()=>{ while(true) { try { using(var p=Process.GetProcessById(parentPid)) { if(p.HasExited) Environment.Exit(0); } } catch { Environment.Exit(0); } Thread.Sleep(500); } }); watcher.IsBackground=true; watcher.Start();
  var security=new PipeSecurity();
  security.SetAccessRuleProtection(true,false);
  security.AddAccessRule(new PipeAccessRule(sid,PipeAccessRights.FullControl,AccessControlType.Allow));
  security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
  using(var pipe=new NamedPipeServerStream(name.Substring(9),PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,4096,4096,security)) {
     var acl=pipe.GetAccessControl(); bool currentUserAllowed=false,networkDenied=false;
     foreach(AuthorizationRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))) {
      var access=(PipeAccessRule)rule; if(access.IdentityReference.Value==sid.Value && access.AccessControlType==AccessControlType.Allow && (access.PipeAccessRights&PipeAccessRights.FullControl)==PipeAccessRights.FullControl) currentUserAllowed=true;
      if(access.IdentityReference.Value==new SecurityIdentifier(WellKnownSidType.NetworkSid,null).Value && access.AccessControlType==AccessControlType.Deny) networkDenied=true;
     }
     Console.Error.WriteLine("管道 ACL 实际读取：当前用户完全控制="+currentUserAllowed+"，网络 SID 已拒绝="+networkDenied); Console.Error.WriteLine("管道 ACL 已生效；等待本机连接"); Console.Error.Flush();
   for(;;) {
    try { pipe.WaitForConnection(); } catch(Exception e) { Console.Error.WriteLine("管道等待中断，尝试重置服务句柄："+e.Message); ResetPipe(pipe); continue; }
    try {
     using(var reader=new StreamReader(pipe,new UTF8Encoding(false),false,4096,true))
     using(var writer=new StreamWriter(pipe,new UTF8Encoding(false),4096,true){AutoFlush=true}) {
      var read=Task.Factory.StartNew<string>(()=>ReadBounded(reader,13*1024*1024));
      if(!read.Wait(10000)) { Console.Error.WriteLine("请求读取超时，已释放连接"); ResetPipe(pipe); continue; }
      var line=read.Result; if(line==null) continue;
      Console.Out.WriteLine(line); Console.Out.Flush();
      var response=ReadBounded(Console.In,13*1024*1024);
      if(response!=null) {
       writer.WriteLine(response); writer.Flush();
       var drain=Task.Factory.StartNew(()=>pipe.WaitForPipeDrain());
       if(!drain.Wait(2000)) Console.Error.WriteLine("等待客户端读取响应超时，重置连接");
      }
     }
    } catch(Exception e) { Console.Error.WriteLine("处理管道请求失败："+e.Message); }
    finally { ResetPipe(pipe); }
   }
  }
 }
 static string ReadBounded(TextReader reader,int limit) {
  var b=new StringBuilder();
  while(true) { int c=reader.Read(); if(c<0) return null; if(c=='\n') return b.ToString(); if(c!='\r') b.Append((char)c); if(b.Length>limit) throw new InvalidDataException("请求/响应超过长度限制"); }
 }
 static void ResetPipe(NamedPipeServerStream pipe) { try { pipe.Disconnect(); } catch { } }
}
