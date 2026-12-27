/**
 * 兜底服务源码里跑代理内核的一段：同一个 exe 的另一个服务。拼进 net-guard-source.ts 一起编译，using 也在那边。
 * 面板那头的说法（管道上的消息）在 ../kernel-service.ts，两边一起改。
 */
export const KERNEL_SERVICE_CS = String.raw`/// <summary>
/// 跑代理内核（mihomo）的服务：面板关着、电脑刚开机时内核也在，名单里的程序照样走代理。
/// 账号是 LocalService，安装时去掉了多余的特权：内核要解析机场给的内容，不能让它有管理员权限
/// </summary>
sealed class KernelService : ServiceBase
{
    readonly KernelHost host;

    public KernelService(string user)
    {
        ServiceName = "AgentPanelProxyKernel";
        CanShutdown = true;
        host = new KernelHost(user);
    }

    protected override void OnStart(string[] args) { host.Start(); }
    protected override void OnStop() { host.Stop(); }
    protected override void OnShutdown() { host.Stop(); }
}

/// <summary>面板交过来的一份：内核的配置原样存着，控制接口的端口和口令单独给，不用去配置里找</summary>
sealed class KernelSetup
{
    public string Hash = "", Config = "", Secret = "";
    public int Port;
}

/// <summary>
/// 面板经命名管道交配置：一次连接一句，一行 JSON 进、一行 JSON 出。
///   apply   换成这份配置；内核在跑就让它重新载入（连着的不断），没在跑就起来。reload=false：面板已经在内核里拨过开关，只要存下来
///   status  现在什么情况
///   stop    停掉，存的也删掉
/// 正在跑的和存着的始终是同一份：载入成功了才存。存盘的加密，里面有静态 IP 的密码
/// </summary>
sealed class KernelHost
{
    const string PipeName = "AgentPanelProxyKernel";
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    static readonly Regex LogLine = new Regex("level=(\\w+) msg=\"?(.*?)\"?$");
    static readonly Regex SubName = new Regex("^[a-z0-9-]{1,40}\\.yaml$");

    readonly string dir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "AgentPanel", "kernel");
    readonly string exe = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "mihomo.exe");
    readonly string user;
    readonly ManualResetEvent stop = new ManualResetEvent(false);
    readonly AutoResetEvent wake = new AutoResetEvent(false);
    /// <summary>起、停、换配置一次只做一件</summary>
    readonly object sync = new object();
    readonly object outLock = new object();
    IntPtr job = IntPtr.Zero;
    Thread keeper, talker;

    KernelSetup now;
    Process proc;
    DateTime startedAt = DateTime.MinValue, endedAt = DateTime.MinValue;
    int fails;
    /// <summary>内核自己报的最后一个错，起不来时给面板看</summary>
    string lastError = "";
    /// <summary>没开起来的本机端口，面板连上来时补给它</summary>
    readonly List<string> listenErrors = new List<string>();

    public KernelHost(string user) { this.user = user; }

    public void Start()
    {
        ServicePointManager.Expect100Continue = false;
        // 本服务没了，内核跟着没：留下一个孤儿会占着端口
        job = KernelJob.Create();
        keeper = new Thread(Keep);
        keeper.IsBackground = true;
        keeper.Start();
        talker = new Thread(Listen);
        talker.IsBackground = true;
        talker.Start();
    }

    public void Stop()
    {
        stop.Set();
        if (keeper != null) keeper.Join(10000);
        if (talker != null) talker.Join(5000);
        lock (sync) Kill();
        Log("service stopped");
    }

    // —— 让内核一直在跑 ——

    void Keep()
    {
        lock (sync)
        {
            try { now = Load(); }
            catch (Exception e) { Log("saved setup is unreadable: " + e.Message); }
        }
        while (!stop.WaitOne(0))
        {
            int wait = 60000;
            lock (sync)
            {
                if (now != null && !Alive())
                {
                    int left = fails == 0 ? 0
                        : (int)(endedAt.AddSeconds(Math.Min(30, 1 << Math.Min(fails - 1, 5))) - DateTime.UtcNow).TotalMilliseconds;
                    if (left > 0) wait = left;
                    else
                    {
                        try { Launch(now); }
                        catch (Exception e)
                        {
                            fails++;
                            endedAt = DateTime.UtcNow;
                            lastError = e.Message;
                            Log("cannot start: " + e.Message);
                            wait = 1000;
                        }
                    }
                }
            }
            WaitHandle.WaitAny(new WaitHandle[] { stop, wake }, wait);
        }
    }

    bool Alive()
    {
        if (proc == null) return false;
        if (!proc.HasExited) return true;
        double ran = (DateTime.UtcNow - startedAt).TotalSeconds;
        fails = ran > 60 ? 1 : fails + 1;
        endedAt = DateTime.UtcNow;
        Log("kernel exited with " + proc.ExitCode + " after " + (int)ran + "s");
        proc.Dispose();
        proc = null;
        return false;
    }

    void Launch(KernelSetup s)
    {
        lock (outLock)
        {
            lastError = "";
            listenErrors.Clear();
        }
        ProcessStartInfo i = new ProcessStartInfo(exe, "-d \"" + dir + "\" -f -");
        i.WorkingDirectory = dir;
        i.UseShellExecute = false;
        i.CreateNoWindow = true;
        i.RedirectStandardInput = true;
        i.RedirectStandardOutput = true;
        i.RedirectStandardError = true;
        i.StandardOutputEncoding = Utf8;
        i.StandardErrorEncoding = Utf8;
        // 内核自己不能再走别的代理
        foreach (string k in new string[] { "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY" }) i.EnvironmentVariables.Remove(k);
        Process p = new Process();
        p.StartInfo = i;
        p.EnableRaisingEvents = true;
        p.Exited += delegate { wake.Set(); };
        p.OutputDataReceived += delegate(object o, DataReceivedEventArgs e) { OnLine(e.Data); };
        p.ErrorDataReceived += delegate(object o, DataReceivedEventArgs e) { OnLine(e.Data); };
        p.Start();
        proc = p;
        startedAt = DateTime.UtcNow;
        KernelJob.Add(job, p);
        p.BeginOutputReadLine();
        p.BeginErrorReadLine();
        byte[] conf = Utf8.GetBytes(s.Config);
        try
        {
            p.StandardInput.BaseStream.Write(conf, 0, conf.Length);
            p.StandardInput.BaseStream.Flush();
            p.StandardInput.Close();
        }
        catch (IOException)
        {
            // 一起来就退出了：原因在它的输出里
        }
        Log("kernel started");
    }

    void Kill()
    {
        if (proc == null) return;
        try
        {
            proc.Kill();
            proc.WaitForExit(5000);
        }
        catch (InvalidOperationException) { }
        catch (Win32Exception) { }
        proc.Dispose();
        proc = null;
        fails = 0;
    }

    /// <summary>只留报错：平常的日志里是用户在上哪些网站，不写进文件</summary>
    void OnLine(string line)
    {
        if (line == null) return;
        Match m = LogLine.Match(line);
        if (!m.Success) return;
        string level = m.Groups[1].Value, msg = m.Groups[2].Value;
        if (level != "error" && level != "fatal") return;
        lock (outLock)
        {
            lastError = msg;
            if (msg.StartsWith("Listener ") && listenErrors.Count < 200) listenErrors.Add(msg);
        }
        Log(level + ": " + msg);
    }

    // —— 换配置 ——

    void Apply(KernelSetup next, Dictionary<string, string> files, bool reload)
    {
        lock (sync)
        {
            bool alive = Alive() && now != null;
            if (alive && now.Hash == next.Hash && Up(now)) return;
            foreach (KeyValuePair<string, string> f in files) Put(Path.Combine(dir, "subs", f.Key), Utf8.GetBytes(f.Value));
            if (alive && now.Port == next.Port && now.Secret == next.Secret && Up(now))
            {
                if (reload) Reload(next);
            }
            else
            {
                Kill();
                try
                {
                    Launch(next);
                    WaitUp(next);
                }
                catch
                {
                    // 起不来就退回原来那份，由 Keep 拉起来
                    Kill();
                    wake.Set();
                    throw;
                }
            }
            Save(next);
            now = next;
            foreach (string old in Directory.GetFiles(Path.Combine(dir, "subs")))
                if (!files.ContainsKey(Path.GetFileName(old))) File.Delete(old);
        }
    }

    void Reload(KernelSetup next)
    {
        lock (outLock) listenErrors.Clear();
        Dictionary<string, object> body = new Dictionary<string, object>();
        body["path"] = "";
        body["payload"] = next.Config;
        Call(next, "PUT", "/configs?force=true", Json().Serialize(body), 20000);
    }

    void Clear()
    {
        lock (sync)
        {
            now = null;
            Kill();
            File.Delete(Path.Combine(dir, "kernel.dat"));
            string subs = Path.Combine(dir, "subs");
            if (Directory.Exists(subs)) Directory.Delete(subs, true);
        }
    }

    void WaitUp(KernelSetup s)
    {
        DateTime end = DateTime.UtcNow.AddSeconds(20);
        while (!Up(s))
        {
            if (proc.WaitForExit(50))
            {
                // 输出是另一个线程在读，等它读完
                proc.WaitForExit();
                lock (outLock) throw new InvalidOperationException(lastError.Length > 0 ? lastError : "kernel exited with " + proc.ExitCode);
            }
            if (stop.WaitOne(0)) throw new InvalidOperationException("service is stopping");
            if (DateTime.UtcNow > end) throw new InvalidOperationException("control port is not answering");
        }
    }

    static bool Up(KernelSetup s)
    {
        try
        {
            Call(s, "GET", "/version", null, 1000);
            return true;
        }
        catch (InvalidOperationException) { return false; }
    }

    static string Call(KernelSetup s, string method, string path, string body, int ms)
    {
        HttpWebRequest r = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + s.Port + path);
        r.Proxy = null;
        r.Method = method;
        r.Timeout = ms;
        r.ReadWriteTimeout = ms;
        r.KeepAlive = false;
        r.Headers["Authorization"] = "Bearer " + s.Secret;
        try
        {
            if (body != null)
            {
                byte[] b = Utf8.GetBytes(body);
                r.ContentType = "application/json";
                r.ContentLength = b.Length;
                using (Stream o = r.GetRequestStream()) o.Write(b, 0, b.Length);
            }
            using (WebResponse w = r.GetResponse()) return Text(w);
        }
        catch (WebException e)
        {
            string why = "";
            if (e.Response != null) using (e.Response) why = Text(e.Response);
            throw new InvalidOperationException(why.Length > 0 ? why : e.Message);
        }
    }

    static string Text(WebResponse w)
    {
        using (StreamReader t = new StreamReader(w.GetResponseStream(), Utf8)) return t.ReadToEnd();
    }

    // —— 存盘 ——

    static JavaScriptSerializer Json()
    {
        JavaScriptSerializer js = new JavaScriptSerializer();
        js.MaxJsonLength = int.MaxValue;
        return js;
    }

    void Save(KernelSetup s)
    {
        Dictionary<string, object> o = new Dictionary<string, object>();
        o["hash"] = s.Hash;
        o["config"] = s.Config;
        o["port"] = s.Port;
        o["secret"] = s.Secret;
        byte[] b = ProtectedData.Protect(Utf8.GetBytes(Json().Serialize(o)), null, DataProtectionScope.LocalMachine);
        Put(Path.Combine(dir, "kernel.dat"), b);
    }

    KernelSetup Load()
    {
        string file = Path.Combine(dir, "kernel.dat");
        if (!File.Exists(file)) return null;
        byte[] b = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.LocalMachine);
        return Read(Json().Deserialize<Dictionary<string, object>>(Utf8.GetString(b)));
    }

    static KernelSetup Read(Dictionary<string, object> o)
    {
        KernelSetup s = new KernelSetup();
        s.Hash = Str(o, "hash");
        s.Config = Str(o, "config");
        s.Secret = Str(o, "secret");
        object port;
        if (!o.TryGetValue("port", out port) || !(port is int)) throw new InvalidOperationException("port is missing");
        s.Port = (int)port;
        return s;
    }

    static string Str(Dictionary<string, object> o, string key)
    {
        object v;
        string s = o.TryGetValue(key, out v) ? v as string : null;
        if (string.IsNullOrEmpty(s)) throw new InvalidOperationException(key + " is missing");
        return s;
    }

    /// <summary>写到旁边再换上：写一半断电时旧的还在</summary>
    static void Put(string file, byte[] body)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file));
        string tmp = file + ".tmp";
        File.WriteAllBytes(tmp, body);
        if (File.Exists(file)) File.Replace(tmp, file, null);
        else File.Move(tmp, file);
    }

    // —— 和面板说话 ——

    void Listen()
    {
        while (!stop.WaitOne(0))
        {
            try
            {
                // 同时只有一个：别的程序不能抢先建一个同名的来骗配置
                using (NamedPipeServerStream s = new NamedPipeServerStream(PipeName, PipeDirection.InOut, 1,
                    PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 65536, 65536, Rights()))
                {
                    IAsyncResult a = s.BeginWaitForConnection(null, null);
                    if (WaitHandle.WaitAny(new WaitHandle[] { stop, a.AsyncWaitHandle }) == 0) return;
                    s.EndWaitForConnection(a);
                    Answer(s);
                }
            }
            catch (Exception e)
            {
                Log("pipe: " + e.Message);
                stop.WaitOne(200);
            }
        }
    }

    PipeSecurity Rights()
    {
        PipeSecurity p = new PipeSecurity();
        p.AddAccessRule(new PipeAccessRule(new SecurityIdentifier("S-1-5-2"), PipeAccessRights.FullControl, AccessControlType.Deny));
        foreach (string sid in new string[] { "S-1-5-18", "S-1-5-32-544" })
            p.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(sid), PipeAccessRights.FullControl, AccessControlType.Allow));
        if (user.Length > 0)
            p.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(user), PipeAccessRights.ReadWrite, AccessControlType.Allow));
        return p;
    }

    void Answer(NamedPipeServerStream s)
    {
        string line = ReadLine(s, 10000);
        if (line == null) return;
        byte[] b = Utf8.GetBytes(Do(line) + "\n");
        s.Write(b, 0, b.Length);
        s.Flush();
        // 等对方读完挂断再关，不然最后一段可能丢
        ReadLine(s, 3000);
    }

    /// <summary>对方挂断、太久不说话时返回 null</summary>
    static string ReadLine(Stream s, int ms)
    {
        DateTime end = DateTime.UtcNow.AddMilliseconds(ms);
        byte[] b = new byte[65536];
        using (MemoryStream all = new MemoryStream())
        {
            while (true)
            {
                int left = (int)(end - DateTime.UtcNow).TotalMilliseconds;
                IAsyncResult a = s.BeginRead(b, 0, b.Length, null, null);
                if (left <= 0 || !a.AsyncWaitHandle.WaitOne(left)) return null;
                int n = s.EndRead(a);
                if (n == 0) return null;
                int nl = Array.IndexOf(b, (byte)10, 0, n);
                all.Write(b, 0, nl < 0 ? n : nl);
                if (nl >= 0) return Utf8.GetString(all.ToArray());
                if (all.Length > 100000000) return null;
            }
        }
    }

    string Do(string line)
    {
        Dictionary<string, object> r = new Dictionary<string, object>();
        string error = "";
        try
        {
            Dictionary<string, object> q = Json().Deserialize<Dictionary<string, object>>(line);
            string op = Str(q, "op");
            if (op == "apply") Apply(Read(q), Files(q), !q.ContainsKey("reload") || !false.Equals(q["reload"]));
            else if (op == "stop") Clear();
            else if (op != "status") throw new InvalidOperationException("unknown op");
        }
        catch (Exception e)
        {
            error = e.Message;
            Log("refused: " + e.Message);
        }
        lock (sync)
        {
            r["up"] = Alive();
            r["hash"] = now == null ? "" : now.Hash;
        }
        lock (outLock) r["listen"] = listenErrors.ToArray();
        r["ok"] = error.Length == 0;
        r["error"] = error;
        return Json().Serialize(r);
    }

    /// <summary>订阅的节点文件：只收成形的名字，写不到别处去</summary>
    static Dictionary<string, string> Files(Dictionary<string, object> q)
    {
        Dictionary<string, string> all = new Dictionary<string, string>();
        object v;
        Dictionary<string, object> o = q.TryGetValue("files", out v) ? v as Dictionary<string, object> : null;
        if (o == null) return all;
        foreach (KeyValuePair<string, object> f in o)
        {
            if (!SubName.IsMatch(f.Key) || !(f.Value is string)) throw new InvalidOperationException("bad file name");
            all[f.Key] = (string)f.Value;
        }
        return all;
    }

    void Log(string line)
    {
        string file = Path.Combine(dir, "kernel.log");
        lock (outLock)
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
}

/// <summary>把子进程和本进程绑在一起：本进程一没，系统把它也结束掉</summary>
static class KernelJob
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObjectW(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    public static IntPtr Create()
    {
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception();
        // JOBOBJECT_EXTENDED_LIMIT_INFORMATION：64 位上 144 字节，LimitFlags 在第 16 字节，0x2000 = 句柄一关全部结束
        IntPtr info = Marshal.AllocHGlobal(144);
        try
        {
            for (int i = 0; i < 144; i++) Marshal.WriteByte(info, i, 0);
            Marshal.WriteInt32(info, 16, 0x2000);
            if (!SetInformationJobObject(job, 9, info, 144)) throw new Win32Exception();
        }
        finally { Marshal.FreeHGlobal(info); }
        return job;
    }

    public static void Add(IntPtr job, Process p)
    {
        // 正好已经退出的加不进去，不要紧
        if (!AssignProcessToJobObject(job, p.Handle) && !p.HasExited) throw new Win32Exception();
    }
}

`
