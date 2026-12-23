// 服务退出之后托盘怎么办。只看退出码、时间和是不是自己要停的，不碰界面，
// 所以能单独编译出来测（scripts/tray/test/ExitPolicyTest.cs，CI 的 tray job 会跑）。
using System;
using System.Collections.Generic;

enum AfterExit
{
    /** 用户选了退出：托盘跟着结束 */
    Quit,
    /** 服务自己要求重启（更新、切换版本） */
    Restart,
    /** 异常退出：直接再拉起来，告诉用户一声 */
    Recover,
    /** 弹窗说明原因，问要不要重新启动 */
    Ask
}

class ExitPolicy
{
    /** 服务要求重启时用这个退出码，和 server/update/index.ts 的 TRAY_RESTART 一致 */
    public const int RestartCode = 75;
    /** 这段时间里第几次异常退出就不再自动拉起：一启动就坏的，反复拉起只是在后台空转，还看不到原因 */
    const int MaxCrashes = 3;
    static readonly TimeSpan Window = TimeSpan.FromMinutes(5);

    readonly Queue<DateTime> crashes = new Queue<DateTime>();

    /** ready：这次启动之后服务就绪过没有。没就绪过说明是起不来（端口被占、已经开着一个），再试也一样，直接给用户看原因 */
    public AfterExit Next(int code, bool quitting, bool ready, DateTime now)
    {
        if (quitting) return AfterExit.Quit;
        if (code == RestartCode) return AfterExit.Restart;
        if (code == 0 || !ready) return AfterExit.Ask;
        while (crashes.Count > 0 && now - crashes.Peek() > Window) crashes.Dequeue();
        crashes.Enqueue(now);
        return crashes.Count < MaxCrashes ? AfterExit.Recover : AfterExit.Ask;
    }

    /** 用户自己点了重新启动：之前的不算，重新数 */
    public void Reset()
    {
        crashes.Clear();
    }
}
