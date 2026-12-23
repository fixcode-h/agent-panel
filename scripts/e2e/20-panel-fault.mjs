/**
 * 端到端测试分片：面板自己的工具连着没调成（用户 2026-12-23）——第 3 次给用户留一条「可能是面板的问题」并让 Agent 停止重试，
 * 之后不重复刷；成功一次重新数。Claude Code 和 Codex 走同一条事件流，两家都跑一遍
 *
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs），
 * 互不影响。总入口 scripts/e2e.mjs 并行跑全部分片并汇总。
 */
import assert from 'node:assert/strict'
import { runShard } from './harness.mjs'

await runShard('面板工具连着没调成', async (api) => {
  const { call, waitFor, step, setupBase, log, readLog } = api
  const { project } = await setupBase()
  const get = (id) => call('GET', `/tasks/${id}`)
  const alerts = (t) => t.messages.filter((m) => m.alert?.kind === 'panel')
  const texts = (t) => JSON.stringify(alerts(t).map((m) => m.text))
  const ok = (tool) => ({ tool, output: '找到 2 处' })
  const bad = (tool, output = 'The operation timed out.') => ({ tool, output, failed: true })

  for (const cli of ['claude', 'codex']) {
    const faults = () => readLog(`${log}.fault`).filter((x) => x.kind === cli)
    let id = ''
    /** 让它照 rows 报一轮工具结果，等这一轮说完；返回对话和这一轮收到的插话 */
    const turn = async (label, ...rows) => {
      const n = faults().length
      const text = `查一下 TOOL_ROWS:${JSON.stringify(rows)}`
      if (id) await call('POST', `/tasks/${id}/messages`, { text })
      else {
        const base = { projectId: project.id, mode: 'chat', agentId: '', cli, askUser: false }
        id = (await call('POST', '/tasks', { ...base, prompt: text })).id
      }
      const t = await waitFor(
        async () => {
          if (faults().length <= n) return undefined
          const x = await get(id)
          return !x.working && x.status !== 'running' ? x : undefined
        },
        { label: `${cli}：${label}`, timeout: 30000 },
      )
      return { t, told: faults().at(-1).steered }
    }

    let r = await turn('坏 2 次、夹着一次参数写错', bad('find'), bad('find', '参数不对：action 写错了'), bad('find'))
    assert.equal(alerts(r.t).length, 0, texts(r.t))
    assert.deepEqual(r.told, [])

    // 计数跨轮接着数：这一轮的第 1 次就是连着的第 3 次，后面再坏不重复说
    r = await turn('第 3 次、第 4 次', bad('find'), bad('find'))
    assert.equal(alerts(r.t).length, 1, texts(r.t))
    assert.match(alerts(r.t)[0].text, /「查找」连着 3 次没调成，已让 Agent 别再重试/)
    assert.match(alerts(r.t)[0].alert.detail, /The operation timed out/)
    assert.equal(r.told.length, 1, 'Agent 只收到一次提醒')
    assert.match(r.told[0], /不是用户发的补充[\s\S]*`find`[\s\S]*不要再重试/)

    r = await turn('成功一次后重新数', ok('find'), bad('find'), bad('find'))
    assert.equal(alerts(r.t).length, 1, texts(r.t))

    // 整批被 CLI 拒掉：各是不同的工具，每个只有一次，也认得出；一批只说一次
    const batch = ['get_status', 'set_plan', 'find', 'vcs_status', 'knowledge_lookup']
    r = await turn('整批被拒', ok('find'), ...batch.map((x) => bad(x, 'user rejected MCP tool call')))
    assert.equal(alerts(r.t).length, 2, texts(r.t))
    assert.equal(r.told.length, 1)
    step(`${cli}：面板工具连着 3 次没调成留一条提示并告诉 Agent，第 4 次不重复，成功一次清零，整批被拒也认得出`)
  }
})
