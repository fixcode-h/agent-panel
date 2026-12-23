// ExitPolicy 的自测：编译成控制台程序直接跑，有一条不对就以 1 退出（见 .github/workflows/ci.yml 的 tray job）
using System;

static class ExitPolicyTest
{
    static int failed;
    static readonly DateTime T0 = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    static void Same(AfterExit want, AfterExit got, string what)
    {
        if (want == got) return;
        failed++;
        Console.WriteLine("不对：" + what + "，应该是 " + want + "，实际 " + got);
    }

    static int Main()
    {
        var p = new ExitPolicy();
        Same(AfterExit.Quit, p.Next(0, true, true, T0), "用户退出");
        Same(AfterExit.Quit, p.Next(1, true, true, T0), "用户退出时服务报了错，也不拉起");
        Same(AfterExit.Restart, p.Next(75, false, true, T0), "更新后重启");
        Same(AfterExit.Ask, p.Next(0, false, true, T0), "服务自己正常停了");
        Same(AfterExit.Ask, p.Next(1, false, false, T0), "没就绪就退出（端口被占）");

        // 上面的都不算异常退出，从这里开始数
        Same(AfterExit.Recover, p.Next(1, false, true, T0), "第一次异常退出");
        Same(AfterExit.Recover, p.Next(-1, false, true, T0.AddMinutes(2)), "第二次");
        Same(AfterExit.Ask, p.Next(134, false, true, T0.AddMinutes(4)), "五分钟内第三次");
        Same(AfterExit.Ask, p.Next(1, false, true, T0.AddMinutes(4.5)), "用户还没管，接着崩");
        p.Reset();
        Same(AfterExit.Recover, p.Next(1, false, true, T0.AddMinutes(5)), "用户点了重新启动，重新数");

        var slow = new ExitPolicy();
        for (int i = 0; i < 10; i++)
            Same(AfterExit.Recover, slow.Next(1, false, true, T0.AddMinutes(i * 3)), "隔三分钟崩一次，第 " + (i + 1) + " 次");

        Console.WriteLine(failed == 0 ? "ExitPolicy 自测通过" : failed + " 条不对");
        return failed == 0 ? 0 : 1;
    }
}
