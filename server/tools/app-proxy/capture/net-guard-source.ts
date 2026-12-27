/**
 * 兜底服务的源码（C# 5；核对网卡的一段在 net-guard-check-source.ts，跑代理内核的服务在 kernel-service-source.ts）：
 * 安装时在用户电脑上用系统自带的 csc 编译，不随面板带编译好的程序。
 * 放成字符串是因为服务端打成单个文件，带不了旁边的资源。改了它要把 NET_GUARD_VERSION 加 1，
 * 面板据此提示重新安装（net-guard-source.test.ts 钉着每个版本的源码哈希，忘了加会失败）；真机行为由 .github/workflows/app-proxy-windows.yml 在 Windows 上跑。
 */
import { KERNEL_SERVICE_CS } from './kernel-service-source.ts'
import { NET_GUARD_CHECK_CS } from './net-guard-check-source.ts'

export const NET_GUARD_VERSION = 2

export const NET_GUARD_CS = String.raw`// Agent 面板「程序走代理」的兜底服务。用 Windows 自带的 csc 在本机编译（只支持 C# 5 语法）。
//
// 名单里的程序的网络请求由接管组件（ProxiFyre）全部转进代理。本服务管着它的配置和起停，再守着一件事：
// 只有它真的在接管时才放行这些程序，其余任何时候都由系统防火墙平台（WFP）拦住。
// - 「拦」是持久规则，写进系统：本服务没起来、崩了、刚开机时都有效；
// - 「放」挂在本服务的动态会话上：进程一没，系统自动收回。只放行试过能接管的网卡：别的代理软件的虚拟网卡、
//   刚插上的网卡接管不到时，经它出去的连接照样拦住。
// 所以接管组件停着、重启、崩溃时，程序只会断网，不会变成直接上网。
//
// 面板把名单写进 C:\ProgramData\AgentPanel\app-proxy，本服务看着这个目录；改接管组件的配置、重启它也由这里做，
// 先收回放行、换好配置、等它跑起来再放行。状态写在自己目录的 status.txt，面板读它。
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

[assembly: System.Reflection.AssemblyTitle("Agent Panel NetGuard")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]

static class Program
{
    static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--clear")
        {
            // 卸载时用：去掉写进系统的全部规则
            try { Wfp.SetBlocks(new List<string>(), new List<ushort>(), new List<string>()); return 0; }
            catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
        }
        if (args.Length > 0 && args[0] == "--check")
        {
            // 云端和安装时自查：结构大小不对就不能往系统里写规则
            string bad = Wfp.CheckLayout();
            Console.WriteLine(bad.Length == 0 ? "ok" : bad);
            return bad.Length == 0 ? 0 : 1;
        }
        if (args.Length > 0 && args[0] == "--kernel") ServiceBase.Run(new KernelService(args.Length > 1 ? args[1] : ""));
        else ServiceBase.Run(new GuardService());
        return 0;
    }
}

sealed class GuardService : ServiceBase
{
    Worker worker;

    public GuardService()
    {
        ServiceName = "AgentPanelNetGuard";
        CanShutdown = true;
    }

    protected override void OnStart(string[] args)
    {
        worker = new Worker();
        worker.Start();
    }

    protected override void OnStop() { if (worker != null) worker.Stop(); }
    protected override void OnShutdown() { if (worker != null) worker.Stop(); }
}

/// <summary>
/// 面板写进来的名单：第一行「#rev 编号」，后面一行一个程序路径，带版本号的文件夹可以是 *。
/// 「#port 端口」是电脑上别的代理软件的本机端口：名单里的程序连它就绕开了指定的代理，要拦。
/// 「#udp 程序路径」的 UDP 也转进代理；没标的程序 UDP 拦下，它们会改用 TCP
/// </summary>
sealed class Input
{
    public string Rev = "";
    public List<ushort> Ports = new List<ushort>();
    public List<string> Apps = new List<string>();
    public List<string> Udp = new List<string>();
    public string Config = "";

    /// <summary>checker 是本服务自己的程序，checkPort 是它在本机听的端口：写进接管名单，用来试接管有没有生效（见 Probe）</summary>
    public static Input Read(string dir, string checker, int checkPort)
    {
        string list = Path.Combine(dir, "apps.txt");
        string conf = Path.Combine(dir, "proxifyre.json");
        if (!File.Exists(list) || !File.Exists(conf)) return null;
        if (new FileInfo(list).Length > 1000000 || new FileInfo(conf).Length > 1000000)
            throw new InvalidOperationException("list too large");
        Input r = new Input();
        foreach (string raw in File.ReadAllLines(list, Encoding.UTF8))
        {
            string line = raw.Trim();
            ushort port;
            if (line.StartsWith("#rev ")) r.Rev = line.Substring(5).Trim();
            else if (line.StartsWith("#port ")) { if (ushort.TryParse(line.Substring(6), out port)) r.Ports.Add(port); }
            else if (line.StartsWith("#udp ")) { if (IsPath(line.Substring(5))) r.Udp.Add(line.Substring(5)); }
            else if (IsPath(line)) r.Apps.Add(line);
        }
        // 这个目录当前用户能写：只认成形的接管配置，重新生成一遍再用，不原样搬别的内容
        JavaScriptSerializer js = new JavaScriptSerializer();
        Dictionary<string, object> o = js.DeserializeObject(File.ReadAllText(conf, Encoding.UTF8)) as Dictionary<string, object>;
        object[] rules = o == null || !o.ContainsKey("proxies") ? null : o["proxies"] as object[];
        if (rules == null) throw new InvalidOperationException("proxifyre.json is not valid");
        Dictionary<string, object> own = new Dictionary<string, object>();
        own["id"] = "agent-panel-check";
        // 服务发起的连接，接管组件有时按程序路径认，有时按服务名认（系统给连接记的归属是服务），两个都写
        own["appNames"] = new object[] { checker, Path.GetFileNameWithoutExtension(checker) };
        own["includeChildren"] = false;
        own["socks5ProxyEndpoint"] = "127.0.0.1:" + checkPort;
        own["supportedProtocols"] = new object[] { "TCP" };
        List<object> all = new List<object>(rules);
        all.Insert(0, own);
        o["proxies"] = all.ToArray();
        r.Config = js.Serialize(o);
        return r;
    }

    static bool IsPath(string s) { return s.Length > 3 && s[1] == ':' && s[2] == '\\'; }
}

/// <summary>
/// 放行的开关。收回放行的有两边：正常换名单时由 Worker 收，出事时由盯着的线程马上收，所以都从这里走。
/// 每收一次编号加 1：核对网卡期间收回过的话，核对的结果作废，不能拿它去放行
/// </summary>
sealed class Gate
{
    readonly object sync = new object();
    IntPtr session = IntPtr.Zero;
    int mark;

    public bool IsOpen { get { lock (sync) return session != IntPtr.Zero; } }
    public int Mark { get { lock (sync) return mark; } }

    public bool Open(int from, List<string> files, List<Route> routes)
    {
        lock (sync)
        {
            if (from != mark) return false;
            IntPtr next = Wfp.OpenPermits(files, routes);
            if (session != IntPtr.Zero) Wfp.Close(session);
            session = next;
            return true;
        }
    }

    public void Close()
    {
        lock (sync)
        {
            mark++;
            if (session == IntPtr.Zero) return;
            Wfp.Close(session);
            session = IntPtr.Zero;
        }
    }
}

sealed class Worker
{
    const string Target = "ProxiFyreService";
    readonly ManualResetEvent stop = new ManualResetEvent(false);
    readonly AutoResetEvent changed = new AutoResetEvent(false);
    /// <summary>engine 换了，盯着的线程要重新等</summary>
    readonly AutoResetEvent rearm = new AutoResetEvent(false);
    readonly AutoResetEvent netChanged = new AutoResetEvent(false);
    readonly AutoResetEvent engineStopping = new AutoResetEvent(false);
    readonly string inputDir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "AgentPanel", "app-proxy");
    readonly string ownDir = AppDomain.CurrentDomain.BaseDirectory;
    readonly Gate gate = new Gate();
    readonly object logLock = new object();
    Thread thread, watch;
    Probe probe;

    string rev;
    List<string> apps = new List<string>();
    List<string> files = new List<string>();
    List<ushort> ports = new List<ushort>();
    /// <summary>UDP 也转进代理的程序，写法和 apps 一样</summary>
    List<string> udp = new List<string>();
    /// <summary>接管组件的进程，结束时会亮</summary>
    volatile WaitHandle engine;
    int engineFails;
    DateTime engineRetry = DateTime.MinValue;
    DateTime expandAt = DateTime.MinValue;
    /// <summary>现在放行着的网卡，上网走的是哪块，下次什么时候再核对</summary>
    List<Route> opened = new List<Route>();
    uint route;
    DateTime verifyAt = DateTime.MinValue;
    string verdict = "";
    string lastStatus = "";

    public void Start()
    {
        thread = new Thread(Run);
        thread.IsBackground = true;
        thread.Start();
        watch = new Thread(Watch);
        watch.IsBackground = true;
        watch.Priority = ThreadPriority.Highest;
        watch.Start();
        NetworkChange.NetworkAddressChanged += delegate { netChanged.Set(); };
    }

    public void Stop()
    {
        stop.Set();
        if (thread != null) thread.Join(15000);
    }

    /// <summary>
    /// 单独一个线程，只做一件事：接管组件一停、网络一变，马上收回放行。
    /// 不和 Run 放在一起，是因为那边核对网卡、展开文件夹时会占住一阵
    /// </summary>
    void Watch()
    {
        while (true)
        {
            WaitHandle e = engine;
            List<WaitHandle> hs = new List<WaitHandle>();
            hs.Add(stop);
            hs.Add(rearm);
            hs.Add(netChanged);
            hs.Add(engineStopping);
            if (e != null) hs.Add(e);
            int hit = WaitHandle.WaitAny(hs.ToArray());
            if (hit == 1) continue;
            gate.Close();
            if (hit == 0) return;
            if (hit == 4) engine = null;
            changed.Set();
            Log(hit == 2 ? "network changed" : hit == 3 ? "engine is stopping" : "engine is gone");
        }
    }

    void Run()
    {
        FileSystemWatcher watcher = null;
        while (!stop.WaitOne(0))
        {
            try
            {
                if (watcher == null && Directory.Exists(inputDir)) watcher = WatchInput();
                if (probe == null) probe = OpenProbe();
                Step();
            }
            catch (Exception e)
            {
                gate.Close();
                Report("error", e.Message);
            }
            // 监视目录偶尔会漏通知，两秒自己看一次
            WaitHandle.WaitAny(new WaitHandle[] { stop, changed }, 2000);
        }
        if (watcher != null) watcher.Dispose();
        gate.Close();
        Native.Unsubscribe();
        Report("stopped", "");
    }

    FileSystemWatcher WatchInput()
    {
        FileSystemWatcher w = new FileSystemWatcher(inputDir, "*.txt");
        FileSystemEventHandler on = delegate { changed.Set(); };
        w.Created += on;
        w.Changed += on;
        w.Renamed += delegate { changed.Set(); };
        w.EnableRaisingEvents = true;
        return w;
    }

    /// <summary>端口写在接管组件的配置里，尽量一直用同一个：换了就要重启它</summary>
    Probe OpenProbe()
    {
        string file = Path.Combine(ownDir, "check-port.txt");
        int port = 0;
        if (File.Exists(file)) int.TryParse(File.ReadAllText(file).Trim(), out port);
        Probe p = new Probe(port);
        if (p.Port != port) File.WriteAllText(file, p.Port.ToString());
        return p;
    }

    void Step()
    {
        Input i = Input.Read(inputDir, Path.Combine(ownDir, "AgentPanelNetGuard.exe"), probe.Port);
        if (i != null && i.Rev != rev) Apply(i);
        if (apps.Count == 0) return;
        if (DateTime.UtcNow > expandAt)
        {
            // 程序自己更新后换了带版本号的文件夹：规则跟着换。接管组件按带 * 的路径认，不用动它
            expandAt = DateTime.UtcNow.AddSeconds(30);
            if (!Paths.Same(Paths.Expand(apps), files)) Rules();
        }
        // 先记编号再看它在不在跑：看完之后它才停的话，编号会变，放行不会生效
        int mark = gate.Mark;
        if (!Running())
        {
            gate.Close();
            ForgetEngine();
            if (DateTime.UtcNow < engineRetry) return;
            Report("starting", "");
            try { StartEngine(); }
            catch (Exception e)
            {
                engineFails++;
                engineRetry = DateTime.UtcNow.AddSeconds(Math.Min(60, 2 << Math.Min(engineFails, 5)));
                Report("error", e.Message);
                return;
            }
            mark = gate.Mark;
            if (!Running()) { changed.Set(); return; }
        }
        engineFails = 0;
        uint best = Routes.Best();
        if ((!gate.IsOpen || best != route || DateTime.UtcNow > verifyAt) && !Verify(mark, best))
        {
            // 核对的时候它停了或网络又变了：马上从头来
            changed.Set();
            return;
        }
        Report(verdict.Length == 0 ? "running" : "error", verdict);
    }

    /// <summary>逐块网卡试一次接管有没有生效，只放行试过的。返回 false：试的过程中情况变了，没放行</summary>
    bool Verify(int mark, uint best)
    {
        bool fresh = !gate.IsOpen;
        List<Route> all = Routes.All();
        List<Route> ok = new List<Route>();
        // 接管组件刚起来时过滤可能还没挂好，多等一会儿；平时核对，两次都没回音才算断
        for (int n = fresh ? 10 : 2; n > 0 && !stop.WaitOne(0) && gate.Mark == mark; n--)
        {
            ok.AddRange(probe.Try(all.FindAll(r => !ok.Contains(r)), fresh ? 500 : 1000));
            if (all.TrueForAll(r => ok.Contains(r) || !(r.Index == best || opened.Exists(x => x.Same(r))))) break;
        }
        Route bare = all.Find(r => r.Index == best && !r.V6 && !ok.Contains(r));
        bool same = !fresh && ok.Count == opened.Count && ok.TrueForAll(r => opened.Exists(x => x.Same(r)));
        if (!same && !gate.Open(mark, files, ok)) return false;
        if (!same) Log("covered: " + Names(ok) + "; not covered: " + Names(all.FindAll(r => !ok.Contains(r))));
        opened = ok;
        route = best;
        // 刚放行时有的网卡可能还没准备好，过几秒再看一遍
        verifyAt = DateTime.UtcNow.AddSeconds(fresh || bare != null ? 4 : 30);
        verdict = bare == null ? "" : "not covered: " + bare.Name;
        return true;
    }

    static string Names(List<Route> routes)
    {
        return routes.Count == 0 ? "-" : string.Join(", ", routes.ConvertAll(r => r.Name + (r.V6 ? " v6" : "")));
    }

    void Apply(Input i)
    {
        ports = i.Ports;
        udp = i.Udp;
        // 接管组件的配置没变，只是别的代理的端口、哪些程序走 UDP 变了：换规则就行，连着的不断
        if (rev != null && i.Apps.Count > 0 && Paths.Same(i.Apps, apps) && EngineConfig() == i.Config)
        {
            Rules();
            rev = i.Rev;
            Log("rules updated");
            return;
        }
        // 顺序不能换：先收回放行，名单里的程序全部拦住，再动接管组件
        gate.Close();
        apps = i.Apps;
        files = Paths.Expand(apps);
        expandAt = DateTime.UtcNow.AddSeconds(30);
        Wfp.SetBlocks(files, ports, Paths.Expand(udp));
        // 加进名单之前就连着的连接不会被接管，断掉让程序重连。早就在名单里的也要断：接管组件换配置要重启，
        // 它替这些程序转着的连接跟着没了，剩下的半截会直接发到网站去
        Net.Kill(files);
        string conf = EngineConfigFile();
        if (apps.Count == 0) StopEngine();
        else if (EngineConfig() != i.Config)
        {
            EndEngine();
            File.WriteAllText(conf, i.Config, new UTF8Encoding(false));
            // 系统可能已经把它拉起来了，那读的是旧配置：再结束一次。结束不掉就当没换过，下次重来
            try { EndEngine(); }
            catch { File.Delete(conf); throw; }
        }
        engineRetry = DateTime.MinValue;
        engineFails = 0;
        rev = i.Rev;
        if (apps.Count == 0) Report("idle", "");
    }

    /// <summary>接管组件不动，只把系统规则换成现在该有的。新旧规则一次换上，已经走着代理的连接不受影响</summary>
    void Rules()
    {
        int mark = gate.Mark;
        List<string> now = Paths.Expand(apps);
        List<string> added = now.FindAll(f => !files.Contains(f));
        bool same = Paths.Same(now, files);
        files = now;
        Wfp.SetBlocks(files, ports, Paths.Expand(udp));
        // 规则写上之前新文件可能已经在跑、连上了：断掉重连一次就走代理了
        Net.Kill(added);
        // 放行着的话把新文件也算进去；这一刻正好收回了就不管，下一次核对网卡时会按新的来
        if (!same && gate.IsOpen) gate.Open(mark, files, opened);
    }

    static string EngineConfig()
    {
        string file = EngineConfigFile();
        return File.Exists(file) ? File.ReadAllText(file, Encoding.UTF8) : "";
    }

    static string EngineConfigFile()
    {
        using (RegistryKey k = Registry.LocalMachine.OpenSubKey("SYSTEM\\CurrentControlSet\\Services\\" + Target))
        {
            string image = k == null ? null : k.GetValue("ImagePath") as string;
            if (string.IsNullOrEmpty(image)) throw new InvalidOperationException("ProxiFyre is not installed");
            image = Environment.ExpandEnvironmentVariables(image).Trim();
            if (image.StartsWith("\"")) image = image.Substring(1, image.IndexOf('"', 1) - 1);
            else
            {
                int end = image.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
                if (end > 0) image = image.Substring(0, end + 4);
            }
            return Path.Combine(Path.GetDirectoryName(image), "app-config.json");
        }
    }

    bool Running()
    {
        Native.ReleaseDeleted();
        using (ServiceController c = new ServiceController(Target))
        {
            // 进程刚没、系统还没更新状态的那一下：等它更新
            for (int n = 0; n < 20; n++)
            {
                c.Refresh();
                if (Status(c) != ServiceControllerStatus.Running) return false;
                WaitHandle e = engine ?? Native.WaitForService(c);
                if (e != null && !e.WaitOne(0))
                {
                    if (engine == null) { engine = e; rearm.Set(); }
                    Native.Subscribe(c, engineStopping);
                    return true;
                }
                engine = null;
                Thread.Sleep(100);
            }
            return false;
        }
    }

    static ServiceControllerStatus Status(ServiceController c)
    {
        try { return c.Status; }
        catch (InvalidOperationException) { throw new InvalidOperationException("ProxiFyre is not installed"); }
    }

    /// <summary>句柄不在这里关：盯着的线程可能正等着它，留给垃圾回收</summary>
    void ForgetEngine()
    {
        engine = null;
        rearm.Set();
    }

    void StartEngine()
    {
        using (ServiceController c = new ServiceController(Target))
        {
            if (c.Status == ServiceControllerStatus.StopPending)
                c.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(20));
            if (c.Status == ServiceControllerStatus.Stopped) c.Start();
            c.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(20));
        }
        if (!Running()) throw new InvalidOperationException("ProxiFyre stopped right after start");
    }

    /// <summary>
    /// 换配置要重启接管组件。正常停它要四五秒，这期间名单里的程序全都连不上；直接结束进程，一秒左右就能换完
    /// </summary>
    void EndEngine()
    {
        ForgetEngine();
        using (ServiceController c = new ServiceController(Target))
        {
            int pid = Native.ServicePid(c);
            if (pid == 0) return;
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    p.Kill();
                    p.WaitForExit(5000);
                }
            }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            catch (Win32Exception) { }
            // 等系统看到它没了：太早去起，系统还以为它在跑
            for (int n = 0; n < 100; n++)
            {
                if (Native.ServicePid(c) != pid) return;
                Thread.Sleep(50);
            }
        }
        StopEngine();
    }

    void StopEngine()
    {
        ForgetEngine();
        using (ServiceController c = new ServiceController(Target))
        {
            if (c.Status == ServiceControllerStatus.Stopped) return;
            if (c.Status != ServiceControllerStatus.StopPending) c.Stop();
            c.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(20));
        }
    }

    /// <summary>断过、恢复过都留一行，出了问题能对着时间看。只写在自己的目录里，卸载时一起删</summary>
    void Log(string line)
    {
        string file = Path.Combine(ownDir, "guard.log");
        lock (logLock)
        {
            try
            {
                FileInfo f = new FileInfo(file);
                if (f.Exists && f.Length > 200000)
                {
                    File.Delete(file + ".old");
                    File.Move(file, file + ".old");
                }
                File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff ") + line + "\r\n");
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    /// <summary>内容没变就不写，免得面板白白被叫醒</summary>
    void Report(string state, string error)
    {
        string s = "state=" + state + "\nrev=" + (rev ?? "") + "\nblocked=" + files.Count + "\nopen=" +
            (gate.IsOpen ? "1" : "0") + "\nerror=" + error.Replace("\r", " ").Replace("\n", " ") + "\n";
        if (s == lastStatus) return;
        try
        {
            string file = Path.Combine(ownDir, "status.txt");
            string tmp = file + ".tmp";
            File.WriteAllText(tmp, s, new UTF8Encoding(false));
            if (File.Exists(file)) File.Delete(file);
            File.Move(tmp, file);
            lastStatus = s;
            Log(state + (error.Length == 0 ? "" : ": " + error));
        }
        catch (IOException)
        {
            // 面板正好在读：两秒后再写
        }
    }
}

${NET_GUARD_CHECK_CS}
${KERNEL_SERVICE_CS}
static class Paths
{
    /// <summary>把带 * 的文件夹展开成真实存在的文件</summary>
    public static List<string> Expand(List<string> patterns)
    {
        List<string> found = new List<string>();
        foreach (string p in patterns)
        {
            string[] parts = p.Split(Path.DirectorySeparatorChar);
            List<string> dirs = new List<string>();
            dirs.Add(parts[0] + Path.DirectorySeparatorChar);
            for (int i = 1; i < parts.Length - 1; i++)
            {
                List<string> next = new List<string>();
                foreach (string d in dirs)
                {
                    if (parts[i].IndexOf('*') < 0) { next.Add(Path.Combine(d, parts[i])); continue; }
                    try { next.AddRange(Directory.GetDirectories(d, parts[i])); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                }
                dirs = next;
            }
            foreach (string d in dirs)
            {
                string f = Path.Combine(d, parts[parts.Length - 1]);
                if (File.Exists(f) && !found.Contains(f)) found.Add(f);
            }
        }
        found.Sort(StringComparer.OrdinalIgnoreCase);
        return found;
    }

    public static bool Same(List<string> a, List<string> b)
    {
        if (a.Count != b.Count) return false;
        for (int i = 0; i < a.Count; i++)
            if (!string.Equals(a[i], b[i], StringComparison.OrdinalIgnoreCase)) return false;
        return true;
    }
}

/// <summary>Windows 过滤平台（系统防火墙底层）的规则</summary>
static class Wfp
{
    [StructLayout(LayoutKind.Sequential)]
    struct Value { public uint type; public ulong v; }

    [StructLayout(LayoutKind.Sequential)]
    struct Condition { public Guid field; public uint match; public Value value; }

    [StructLayout(LayoutKind.Sequential)]
    struct Blob { public uint size; public IntPtr data; }

    [StructLayout(LayoutKind.Sequential)]
    struct Session
    {
        public Guid key;
        public IntPtr name, description;
        public uint flags, txnWait, pid;
        public IntPtr sid, user;
        public int kernel;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SubLayer
    {
        public Guid key;
        public IntPtr name, description;
        public uint flags;
        public IntPtr provider;
        public Blob data;
        public ushort weight;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Filter
    {
        public Guid key;
        public IntPtr name, description;
        public uint flags;
        public IntPtr provider;
        public Blob data;
        public Guid layer;
        public Guid subLayer;
        public Value weight;
        public uint conditionCount;
        public IntPtr conditions;
        public uint action;
        public Guid actionFilter;
        public ulong context0, context1;
        public IntPtr reserved;
        public ulong id;
        public Value effectiveWeight;
    }

    [DllImport("fwpuclnt.dll", CharSet = CharSet.Unicode)]
    static extern uint FwpmEngineOpen0(string server, uint auth, IntPtr identity, ref Session session, out IntPtr engine);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmEngineClose0(IntPtr engine);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmTransactionBegin0(IntPtr engine, uint flags);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmTransactionCommit0(IntPtr engine);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmTransactionAbort0(IntPtr engine);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmSubLayerAdd0(IntPtr engine, ref SubLayer layer, IntPtr sd);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmSubLayerDeleteByKey0(IntPtr engine, ref Guid key);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmFilterAdd0(IntPtr engine, ref Filter filter, IntPtr sd, out ulong id);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmFilterDeleteById0(IntPtr engine, ulong id);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmFilterCreateEnumHandle0(IntPtr engine, IntPtr template, out IntPtr handle);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmFilterEnum0(IntPtr engine, IntPtr handle, uint want, out IntPtr entries, out uint got);
    [DllImport("fwpuclnt.dll")] static extern uint FwpmFilterDestroyEnumHandle0(IntPtr engine, IntPtr handle);
    [DllImport("fwpuclnt.dll", CharSet = CharSet.Unicode)]
    static extern uint FwpmGetAppIdFromFileName0(string file, out IntPtr blob);
    [DllImport("fwpuclnt.dll")] static extern void FwpmFreeMemory0(ref IntPtr p);

    static readonly Guid Layer4 = new Guid("c38d57d1-05a7-4c33-904f-7fbceee60e82");
    static readonly Guid Layer6 = new Guid("4a72393b-319f-44bc-84c3-ba54dcb3b6b4");
    static readonly Guid FieldApp = new Guid("d78e1e87-8644-4ea5-9437-d809ecefc971");
    static readonly Guid FieldFlags = new Guid("632ce23b-5167-435c-86d7-e903684aa80c");
    static readonly Guid FieldProtocol = new Guid("3971ef2b-623e-4f9a-8cb1-6e79b806b9a7");
    static readonly Guid FieldAddress = new Guid("b235ae9a-1d64-49b8-a44c-5ff3d9095045");
    static readonly Guid FieldInterface = new Guid("4cd62a49-59c3-4969-b7f3-bda5d32890a4");
    static readonly Guid FieldPort = new Guid("c35a604d-d22b-4e1a-91b4-68f674ee674b");
    /// <summary>我们自己的一层：只删得到自己写的规则</summary>
    static readonly Guid Own = new Guid("6f1d0c52-7a3e-4c0b-9e55-2f7a51c4d9b1");

    const uint Block = 0x1001, Permit = 0x1002;
    const uint TUint8 = 1, TUint16 = 2, TUint32 = 3, TUint64 = 4, TBlob = 12, TV4Mask = 0x100, TV6Mask = 0x101;
    const uint AlreadyExists = 0x80320009;

    public static string CheckLayout()
    {
        if (IntPtr.Size != 8) return "64-bit only";
        StringBuilder s = new StringBuilder();
        Size(s, typeof(Value), 16);
        Size(s, typeof(Condition), 40);
        Size(s, typeof(Session), 72);
        Size(s, typeof(SubLayer), 72);
        Size(s, typeof(Filter), 200);
        At(s, "subLayer", 80);
        At(s, "weight", 96);
        At(s, "conditions", 120);
        At(s, "action", 128);
        At(s, "context0", 152);
        At(s, "id", 176);
        return s.ToString();
    }

    static void Size(StringBuilder s, Type t, int want)
    {
        int n = Marshal.SizeOf(t);
        if (n != want) s.Append(t.Name + "=" + n + " ");
    }

    static void At(StringBuilder s, string field, int want)
    {
        int n = Marshal.OffsetOf(typeof(Filter), field).ToInt32();
        if (n != want) s.Append(field + "@" + n + " ");
    }

    static void Check(uint code, string what)
    {
        if (code != 0) throw new InvalidOperationException("WFP " + what + " failed: 0x" + code.ToString("X8"));
    }

    static IntPtr OpenEngine(bool dynamic)
    {
        string bad = CheckLayout();
        if (bad.Length > 0) throw new InvalidOperationException("WFP layout: " + bad);
        Session s = new Session();
        s.flags = dynamic ? 1u : 0u;
        s.txnWait = 10000;
        IntPtr e;
        Check(FwpmEngineOpen0(null, 10, IntPtr.Zero, ref s, out e), "open");
        return e;
    }

    public static void Close(IntPtr engine) { FwpmEngineClose0(engine); }

    /// <summary>名单里的程序：本机和局域网放行，别的代理软件的端口全拦，其余默认拦住（接管组件在跑时另外放行）。写进系统，重启后还在</summary>
    public static void SetBlocks(List<string> files, List<ushort> ports, List<string> udp)
    {
        IntPtr e = OpenEngine(false);
        try
        {
            Check(FwpmTransactionBegin0(e, 0), "begin");
            try
            {
                foreach (ulong id in OwnFilters(e)) Check(FwpmFilterDeleteById0(e, id), "delete");
                using (Memory m = new Memory())
                {
                    SubLayer l = new SubLayer();
                    l.key = Own;
                    l.name = m.Text("Agent Panel");
                    l.flags = 1;
                    l.weight = 0xFFFF;
                    uint r = FwpmSubLayerAdd0(e, ref l, IntPtr.Zero);
                    if (r != AlreadyExists) Check(r, "sublayer");
                    foreach (string f in files)
                    {
                        IntPtr app;
                        // 刚好被删掉、换掉的文件：跳过，下一次展开会补上
                        if (FwpmGetAppIdFromFileName0(Native.RealPath(f), out app) != 0) continue;
                        try { AddBlocks(e, m, app, ports, udp.Contains(f)); }
                        finally { FwpmFreeMemory0(ref app); }
                    }
                }
                Check(FwpmTransactionCommit0(e), "commit");
                // 名单空了：连自己那一层也不留。放行的会话还没关时删不掉，不影响
                if (files.Count == 0) { Guid own = Own; FwpmSubLayerDeleteByKey0(e, ref own); }
            }
            catch
            {
                FwpmTransactionAbort0(e);
                throw;
            }
        }
        finally { FwpmEngineClose0(e); }
    }

    static void AddBlocks(IntPtr e, Memory m, IntPtr app, List<ushort> ports, bool udpToo)
    {
        Condition id = Cond(FieldApp, 0, TBlob, (ulong)app.ToInt64());
        Condition loop = Cond(FieldFlags, 6, TUint32, 1);
        Condition udp = Cond(FieldProtocol, 0, TUint8, 17);
        Condition notDns = Cond(FieldPort, 10, TUint16, 53);
        List<Condition> others = new List<Condition>();
        others.Add(id);
        others.Add(loop);
        // 同一个字段写几条是「任意一个」
        foreach (ushort p in ports) others.Add(Cond(FieldPort, 0, TUint16, p));
        foreach (bool v6 in new bool[] { false, true })
        {
            List<Condition> lan = new List<Condition>();
            lan.Add(id);
            if (v6)
            {
                lan.Add(Cond(FieldAddress, 0, TV6Mask, m.V6(0xfe, 0x80, 10)));
                lan.Add(Cond(FieldAddress, 0, TV6Mask, m.V6(0xfc, 0x00, 7)));
                lan.Add(Cond(FieldAddress, 0, TV6Mask, m.V6(0xff, 0x00, 8)));
            }
            else
            {
                lan.Add(Cond(FieldAddress, 0, TV4Mask, m.V4(0x0A000000, 0xFF000000)));
                lan.Add(Cond(FieldAddress, 0, TV4Mask, m.V4(0xAC100000, 0xFFF00000)));
                lan.Add(Cond(FieldAddress, 0, TV4Mask, m.V4(0xC0A80000, 0xFFFF0000)));
                lan.Add(Cond(FieldAddress, 0, TV4Mask, m.V4(0xA9FE0000, 0xFFFF0000)));
                lan.Add(Cond(FieldAddress, 0, TV4Mask, m.V4(0xE0000000, 0xF0000000)));
            }
            // 序号大的先看：别的代理 → 本机 → 局域网 → 不转进代理的 UDP → （接管组件在跑时的放行，见 OpenPermits）→ 全拦
            if (ports.Count > 0) Add(e, m, v6, 15, Block, true, others.ToArray());
            Add(e, m, v6, 14, Permit, true, id, loop);
            Add(e, m, v6, 13, Permit, true, lan.ToArray());
            if (!udpToo) Add(e, m, v6, 12, Block, true, id, udp, notDns);
            Add(e, m, v6, 5, Block, true, id);
        }
    }

    /// <summary>接管组件在跑：试过能接管的网卡上放行（出去的包会被它转进代理）。返回的会话一关、进程一没，放行就没了</summary>
    public static IntPtr OpenPermits(List<string> files, List<Route> routes)
    {
        IntPtr e = OpenEngine(true);
        try
        {
            Check(FwpmTransactionBegin0(e, 0), "begin");
            using (Memory m = new Memory())
            {
                foreach (string f in files)
                {
                    IntPtr app;
                    if (FwpmGetAppIdFromFileName0(Native.RealPath(f), out app) != 0) continue;
                    try
                    {
                        foreach (bool v6 in new bool[] { false, true })
                        {
                            List<Condition> on = new List<Condition>();
                            on.Add(Cond(FieldApp, 0, TBlob, (ulong)app.ToInt64()));
                            foreach (Route r in routes)
                                if (r.V6 == v6) on.Add(Cond(FieldInterface, 0, TUint64, m.U64(r.Luid)));
                            if (on.Count > 1) Add(e, m, v6, 10, Permit, false, on.ToArray());
                        }
                    }
                    finally { FwpmFreeMemory0(ref app); }
                }
            }
            Check(FwpmTransactionCommit0(e), "commit");
            return e;
        }
        catch
        {
            FwpmEngineClose0(e);
            throw;
        }
    }

    static List<ulong> OwnFilters(IntPtr e)
    {
        List<ulong> ids = new List<ulong>();
        IntPtr h;
        Check(FwpmFilterCreateEnumHandle0(e, IntPtr.Zero, out h), "enum");
        try
        {
            while (true)
            {
                IntPtr entries;
                uint n;
                Check(FwpmFilterEnum0(e, h, 256, out entries, out n), "enum");
                for (int i = 0; i < n; i++)
                {
                    Filter f = (Filter)Marshal.PtrToStructure(Marshal.ReadIntPtr(entries, i * IntPtr.Size), typeof(Filter));
                    // 动态会话里的放行不归这里删：它们跟着会话走
                    if (f.subLayer == Own && (f.flags & 1) != 0) ids.Add(f.id);
                }
                if (entries != IntPtr.Zero) FwpmFreeMemory0(ref entries);
                if (n < 256) return ids;
            }
        }
        finally { FwpmFilterDestroyEnumHandle0(e, h); }
    }

    static Condition Cond(Guid field, uint match, uint type, ulong v)
    {
        Condition c = new Condition();
        c.field = field;
        c.match = match;
        c.value.type = type;
        c.value.v = v;
        return c;
    }

    static void Add(IntPtr e, Memory m, bool v6, byte weight, uint action, bool persistent, params Condition[] cs)
    {
        Filter f = new Filter();
        f.key = Guid.NewGuid();
        f.name = m.Text(action == Block ? "Agent Panel: block" : "Agent Panel: permit");
        f.flags = persistent ? 1u : 0u;
        f.layer = v6 ? Layer6 : Layer4;
        f.subLayer = Own;
        f.weight.type = TUint8;
        f.weight.v = weight;
        f.conditionCount = (uint)cs.Length;
        f.conditions = m.Array(cs);
        f.action = action;
        ulong id;
        Check(FwpmFilterAdd0(e, ref f, IntPtr.Zero, out id), "add");
    }

    /// <summary>交给系统的内存，用完一起还</summary>
    sealed class Memory : IDisposable
    {
        readonly List<IntPtr> all = new List<IntPtr>();

        IntPtr Take(int size)
        {
            IntPtr p = Marshal.AllocHGlobal(size);
            all.Add(p);
            return p;
        }

        public IntPtr Text(string s)
        {
            IntPtr p = Marshal.StringToHGlobalUni(s);
            all.Add(p);
            return p;
        }

        public IntPtr Array(Condition[] cs)
        {
            int size = Marshal.SizeOf(typeof(Condition));
            IntPtr p = Take(size * cs.Length);
            for (int i = 0; i < cs.Length; i++) Marshal.StructureToPtr(cs[i], new IntPtr(p.ToInt64() + i * size), false);
            return p;
        }

        public ulong V4(uint addr, uint mask)
        {
            IntPtr p = Take(8);
            Marshal.WriteInt32(p, 0, unchecked((int)addr));
            Marshal.WriteInt32(p, 4, unchecked((int)mask));
            return (ulong)p.ToInt64();
        }

        /// <summary>64 位的数，系统要的是指针</summary>
        public ulong U64(ulong v)
        {
            IntPtr p = Take(8);
            Marshal.WriteInt64(p, unchecked((long)v));
            return (ulong)p.ToInt64();
        }

        public ulong V6(byte a, byte b, byte prefix)
        {
            IntPtr p = Take(20);
            for (int i = 0; i < 20; i++) Marshal.WriteByte(p, i, 0);
            Marshal.WriteByte(p, 0, a);
            Marshal.WriteByte(p, 1, b);
            Marshal.WriteByte(p, 16, prefix);
            return (ulong)p.ToInt64();
        }

        public void Dispose()
        {
            foreach (IntPtr p in all) Marshal.FreeHGlobal(p);
            all.Clear();
        }
    }
}

/// <summary>断开程序现有的连接：加进名单之前连上的不经过接管组件，不断的话会一直直接连着</summary>
static class Net
{
    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool order, int family, int kind, uint reserved);
    [DllImport("iphlpapi.dll")]
    static extern uint SetTcpEntry(int[] row);

    public static void Kill(List<string> files)
    {
        if (files.Count == 0) return;
        HashSet<string> want = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string f in files) { want.Add(f); want.Add(Native.RealPath(f)); }
        HashSet<int> pids = new HashSet<int>();
        foreach (Process p in Process.GetProcesses())
        {
            string image = Native.ImageOf(p.Id);
            if (image != null && want.Contains(image)) pids.Add(p.Id);
            p.Dispose();
        }
        if (pids.Count == 0) return;
        int size = 0;
        GetExtendedTcpTable(IntPtr.Zero, ref size, false, 2, 5, 0);
        IntPtr buf = Marshal.AllocHGlobal(size += 4096);
        try
        {
            if (GetExtendedTcpTable(buf, ref size, false, 2, 5, 0) != 0) return;
            int n = Marshal.ReadInt32(buf);
            for (int i = 0; i < n; i++)
            {
                int[] row = new int[6];
                Marshal.Copy(new IntPtr(buf.ToInt64() + 4 + i * 24), row, 0, 6);
                // 5 = 已连上；只断连到外面的
                if (row[0] != 5 || !pids.Contains(row[5]) || IsLocal(row[3])) continue;
                SetTcpEntry(new int[] { 12, row[1], row[2], row[3], row[4] });
            }
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    /// <summary>地址按网络字节序存，低位是第一段</summary>
    public static bool IsLocal(int address)
    {
        int a = address & 0xFF, b = (address >> 8) & 0xFF;
        return a == 127 || a == 10 || (a == 172 && b >= 16 && b < 32) || (a == 192 && b == 168) || (a == 169 && b == 254);
    }
}

static class Native
{
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sec, uint mode, uint flags, IntPtr t);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern int GetFinalPathNameByHandleW(SafeFileHandle h, StringBuilder name, int size, uint flags);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool QueryServiceStatusEx(SafeHandle service, int level, int[] status, int size, out int needed);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate void ServiceChanged(uint what, IntPtr context);
    [DllImport("sechost.dll")]
    static extern uint SubscribeServiceChangeNotifications(SafeHandle service, int kind, ServiceChanged fn, IntPtr context, out IntPtr registration);
    [DllImport("sechost.dll")]
    static extern void UnsubscribeServiceChangeNotifications(IntPtr registration);

    static ServiceChanged onServiceChange;
    static SafeHandle subscribed;
    static IntPtr registration = IntPtr.Zero;
    /// <summary>正在被卸载</summary>
    static volatile bool deleted;

    /// <summary>
    /// 有人在「服务」里停接管组件时，它先摘掉过滤、过一会儿进程才退出，等进程结束就晚了。
    /// 系统在它开始停的那一刻就会通知，收到马上收回放行
    /// </summary>
    public static void Subscribe(ServiceController c, EventWaitHandle stopping)
    {
        if (registration != IntPtr.Zero) return;
        onServiceChange = delegate(uint what, IntPtr context)
        {
            // 1 = 停了，4 = 正在停，0x200 = 要删掉；0 = 系统没说是什么，按最坏的算
            if ((what & 0x200) != 0) deleted = true;
            if (what == 0 || (what & 0x205) != 0) stopping.Set();
        };
        subscribed = c.ServiceHandle;
        // 2 = SC_EVENT_STATUS_CHANGE
        uint r = SubscribeServiceChangeNotifications(subscribed, 2, onServiceChange, IntPtr.Zero, out registration);
        if (r != 0) throw new InvalidOperationException("service notification failed: " + r);
    }

    /// <summary>句柄不还的话，用户卸载它时系统删不掉这个服务</summary>
    public static void ReleaseDeleted() { if (deleted) Unsubscribe(); }

    public static void Unsubscribe()
    {
        if (registration != IntPtr.Zero) UnsubscribeServiceChangeNotifications(registration);
        registration = IntPtr.Zero;
        if (subscribed != null) subscribed.Dispose();
        subscribed = null;
        deleted = false;
    }

    /// <summary>服务的进程号；没在跑是 0</summary>
    public static int ServicePid(ServiceController c)
    {
        int[] st = new int[9];
        int needed;
        return QueryServiceStatusEx(c.ServiceHandle, 0, st, 36, out needed) ? st[7] : 0;
    }

    /// <summary>服务进程结束时会亮的信号；进程已经没了返回 null</summary>
    public static WaitHandle WaitForService(ServiceController c)
    {
        int pid = ServicePid(c);
        if (pid == 0) return null;
        // 0x00100000 = SYNCHRONIZE
        IntPtr h = OpenProcess(0x00100000, false, pid);
        if (h == IntPtr.Zero) return null;
        ManualResetEvent e = new ManualResetEvent(false);
        e.SafeWaitHandle = new SafeWaitHandle(h, true);
        return e;
    }

    public static string ImageOf(int pid)
    {
        // 0x1000 = PROCESS_QUERY_LIMITED_INFORMATION
        IntPtr h = OpenProcess(0x1000, false, pid);
        if (h == IntPtr.Zero) return null;
        try
        {
            StringBuilder s = new StringBuilder(2048);
            int n = s.Capacity;
            return QueryFullProcessImageNameW(h, 0, s, ref n) ? s.ToString() : null;
        }
        finally { CloseHandle(h); }
    }

    /// <summary>路径里有链接（nvm 的 nodejs 文件夹）时换成真实位置：系统按真实位置认程序</summary>
    public static string RealPath(string file)
    {
        using (SafeFileHandle h = CreateFileW(file, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero))
        {
            if (h.IsInvalid) return file;
            StringBuilder s = new StringBuilder(2048);
            int n = GetFinalPathNameByHandleW(h, s, s.Capacity, 0);
            if (n <= 0 || n >= s.Capacity) return file;
            string p = s.ToString();
            return p.StartsWith("\\\\?\\") && !p.StartsWith("\\\\?\\UNC\\") ? p.Substring(4) : file;
        }
    }
}
`
