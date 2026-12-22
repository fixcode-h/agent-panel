/**
 * 兜底服务源码里核对网卡的一段：列出能上网的网卡，逐块试接管有没有生效。拼进 net-guard-source.ts 一起编译，
 * using 也在那边。
 */
export const NET_GUARD_CHECK_CS = String.raw`/// <summary>一块网卡的一个出口：IPv4、IPv6 各算一个</summary>
sealed class Route
{
    public ulong Luid;
    public uint Index;
    public string Name = "";
    public IPAddress Local;
    public bool V6 { get { return Local.AddressFamily == AddressFamily.InterNetworkV6; } }
    public bool Same(Route o) { return Luid == o.Luid && V6 == o.V6; }
}

static class Routes
{
    [DllImport("iphlpapi.dll")] static extern uint GetBestInterfaceEx(byte[] address, out uint index);
    [DllImport("iphlpapi.dll")] static extern uint ConvertInterfaceIndexToLuid(uint index, out ulong luid);

    /// <summary>现在往外连走的是哪块网卡；没有网络时是 0</summary>
    public static uint Best()
    {
        // sockaddr_in：AF_INET，地址 1.1.1.1。只查路由表，不发东西
        byte[] to = new byte[28];
        to[0] = 2;
        to[4] = to[5] = to[6] = to[7] = 1;
        uint index;
        return GetBestInterfaceEx(to, out index) == 0 ? index : 0;
    }

    public static List<Route> All()
    {
        List<Route> all = new List<Route>();
        foreach (NetworkInterface n in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (n.OperationalStatus != OperationalStatus.Up || n.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            try
            {
                IPInterfaceProperties p = n.GetIPProperties();
                IPAddress v4 = null, v6 = null;
                foreach (UnicastIPAddressInformation u in p.UnicastAddresses)
                {
                    if (u.Address.AddressFamily == AddressFamily.InterNetwork) v4 = v4 ?? u.Address;
                    else if (!u.Address.IsIPv6LinkLocal) v6 = v6 ?? u.Address;
                }
                if (v4 != null) Add(all, n, v4, p.GetIPv4Properties().Index);
                if (v6 != null) Add(all, n, v6, p.GetIPv6Properties().Index);
            }
            catch (NetworkInformationException)
            {
                // 刚好被拔掉的网卡：不放行它就是了
            }
        }
        return all;
    }

    static void Add(List<Route> all, NetworkInterface n, IPAddress local, int index)
    {
        Route r = new Route();
        r.Index = (uint)index;
        r.Local = local;
        r.Name = n.Name;
        if (ConvertInterfaceIndexToLuid(r.Index, out r.Luid) == 0) all.Add(r);
    }
}

/// <summary>
/// 试接管有没有生效。本服务自己也写在接管组件的名单里：从一块网卡往一个保留地址（谁也不会用）连一下，
/// 真被接管了的话，这条连接会送到下面这个本机端口，说要连哪个地址哪个端口；每次用不同的端口号对上。
/// 光看「连上了」不行：别的代理软件的虚拟网卡也会替对方答应
/// </summary>
sealed class Probe
{
    static readonly IPAddress To4 = IPAddress.Parse("192.0.2.1");
    static readonly IPAddress To6 = IPAddress.Parse("2001:db8::1");
    readonly Socket listener = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
    readonly HashSet<int> seen = new HashSet<int>();
    readonly AutoResetEvent hit = new AutoResetEvent(false);
    readonly Random random = new Random();
    public readonly int Port;

    public Probe(int want)
    {
        listener.ExclusiveAddressUse = true;
        try { listener.Bind(new IPEndPoint(IPAddress.Loopback, want)); }
        catch (SocketException) { listener.Bind(new IPEndPoint(IPAddress.Loopback, 0)); }
        listener.Listen(64);
        Port = ((IPEndPoint)listener.LocalEndPoint).Port;
        Thread t = new Thread(Accept);
        t.IsBackground = true;
        t.Start();
    }

    void Accept()
    {
        while (true)
        {
            Socket c;
            try { c = listener.Accept(); }
            catch (SocketException) { continue; }
            ThreadPool.QueueUserWorkItem(delegate { Serve(c); });
        }
    }

    /// <summary>扮演一个 socks5 代理：听完要连哪里就挂断</summary>
    void Serve(Socket c)
    {
        try
        {
            using (c)
            {
                c.ReceiveTimeout = 3000;
                c.SendTimeout = 3000;
                byte[] b = new byte[260];
                if (!Read(c, b, 2) || !Read(c, b, b[1])) return;
                c.Send(new byte[] { 5, 0 });
                if (!Read(c, b, 4)) return;
                int len = b[3] == 1 ? 4 : b[3] == 4 ? 16 : 0;
                if (len == 0 || !Read(c, b, len + 2)) return;
                lock (seen) seen.Add((b[len] << 8) | b[len + 1]);
                hit.Set();
                c.Send(new byte[] { 5, 1, 0, 1, 0, 0, 0, 0, 0, 0 });
            }
        }
        catch (SocketException) { }
    }

    static bool Read(Socket c, byte[] to, int n)
    {
        for (int got = 0; got < n;)
        {
            int k = c.Receive(to, got, n - got, SocketFlags.None);
            if (k <= 0) return false;
            got += k;
        }
        return true;
    }

    /// <summary>每个出口各试一次，返回接管到的；全到齐就提前回来</summary>
    public List<Route> Try(List<Route> routes, int ms)
    {
        List<Socket> open = new List<Socket>();
        Dictionary<int, Route> sent = new Dictionary<int, Route>();
        List<Route> ok = new List<Route>();
        try
        {
            lock (seen) seen.Clear();
            foreach (Route r in routes)
            {
                int port;
                do port = random.Next(20000, 60000); while (sent.ContainsKey(port));
                Socket s = new Socket(r.Local.AddressFamily, SocketType.Stream, ProtocolType.Tcp);
                open.Add(s);
                try
                {
                    s.Blocking = false;
                    s.Bind(new IPEndPoint(r.Local, 0));
                    s.Connect(new IPEndPoint(r.V6 ? To6 : To4, port));
                }
                catch (SocketException e)
                {
                    // 10035 = 正在连；别的错误（这块网卡出不去）就是没接管到
                    if (e.ErrorCode != 10035) continue;
                }
                sent[port] = r;
            }
            DateTime end = DateTime.UtcNow.AddMilliseconds(ms);
            while (sent.Count > 0)
            {
                lock (seen)
                    foreach (int port in seen)
                    {
                        Route r;
                        if (!sent.TryGetValue(port, out r)) continue;
                        ok.Add(r);
                        sent.Remove(port);
                    }
                int left = (int)(end - DateTime.UtcNow).TotalMilliseconds;
                if (sent.Count == 0 || left <= 0) break;
                hit.WaitOne(left);
            }
            return ok;
        }
        finally { foreach (Socket s in open) s.Close(); }
    }
}
`
