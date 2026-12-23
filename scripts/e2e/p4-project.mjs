/**
 * P4 项目的端到端分片共用的那一半（21-p4、22-p4-turns、23-p4-review）：起一个真的 p4d（server/vcs/fixtures/real-p4.ts：临时目录、
 * 只听 127.0.0.1，用完删掉），建一个项目，让假 CLI 照真的 Claude Code / Codex 那样改文件（scripts/fake-cli/edits.mjs：
 * 先问钩子，只读的写不动）。本机没有 p4d 时整片跳过、汇总里写明没测
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { runShard, skipShard } from './harness.mjs'
import { noP4, startP4Sample } from '../../server/vcs/fixtures/real-p4.ts'

/** 一家 CLI 的钩子要多新的版本才装：假 CLI 默认报 0.0.1，这里报一个两家都够的 */
const CLI_VERSION = '2.1.300'

const say = (x) => JSON.stringify(x)
const allOk = (did) =>
  assert.deepEqual(
    did.filter((x) => x.error || x.deny),
    [],
    say(did),
  )
/** 第 i 步里钩子补给模型的话；改 Lua、C++ 时一起带来的代码规范全文去掉 */
const notes = (did, i = 0) => did[i].notes.join('\n').replace(/<skill [\s\S]*<\/skill>/, '')

export async function runP4Shard(name, fn) {
  if (noP4) skipShard(name, noP4)
  // 本机自己的 P4 设置（P4PORT、P4CLIENT……）不能带进服务：只连这里起的
  for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
  const { p4, me, mate, project: dir } = await startP4Sample()
  const { PATH, P4CONFIG, P4ENVIRO, P4TICKETS } = p4.env
  const env = {
    ...{ PATH, P4CONFIG, P4ENVIRO, P4TICKETS },
    // 只让 EDITS 改文件：假 CLI 平时顺手写的那个文件不经过钩子
    FAKE_NO_OUTPUT_FILE: '1',
    // 服务器不回话时一条 p4 最多等这么久（平时一分钟）
    AGENT_PANEL_VCS_TIMEOUT_MS: '5000',
    // 计划没做完时面板过两秒会自己推一句。用例两步之间也差不多停这么久，撞上时下一句成了插话，假 CLI 不照插话里的清单做，
    // 用例就一直等到超时。这几片不测它，关掉（21-review-delta 也是）
    AGENT_PANEL_PLAN_NUDGE_MS: '600000',
  }

  const run = async (api) => {
    const { call, waitDone, putSettings, createAgents, createWorkflow, log, readLog, tmp } = api
    await putSettings()
    writeFileSync(`${log}.ver`, CLI_VERSION)
    await call('GET', '/clis?refresh=1')
    const { A, B, C } = await createAgents()
    const { wf } = await createWorkflow(A, B, C)
    const project = await call('POST', '/projects', {
      name: 'P4 项目',
      description: '',
      path: dir,
      categoryId: '',
      workflowId: wf.id,
      childIsolation: 'claim',
    })

    let seq = 0
    /** 写一份清单，返回任务里的标记和取结果的函数 */
    const script = (steps, merge) => {
      const file = path.join(tmp, `edits-${++seq}.json`)
      writeFileSync(file, JSON.stringify({ steps, merge }))
      return {
        mark: `EDITS(${file})`,
        did: () => readLog(`${log}.did`).filter((x) => x.script === path.basename(file)),
      }
    }
    /** 开一个对话（或在 id 这个对话里接着说），让它照 steps 做，等这一轮结束 */
    const turn = async (label, steps, { cli = 'claude', id } = {}) => {
      const s = script(steps)
      const text = `${label} ${s.mark}`
      if (id) await call('POST', `/tasks/${id}/messages`, { text })
      else {
        const base = { projectId: project.id, mode: 'chat', agentId: '', cli, askUser: false }
        id = (await call('POST', '/tasks', { ...base, prompt: text })).id
      }
      const t = await waitDone(id, 60000)
      const did = s.did()
      assert.equal(did.length, steps.length, `${label}：${steps.length} 步都做了 ${say(did)}`)
      return { t, id, did }
    }
    /** 两段用例之间把工作区收拾干净：没提交的改动全部还原，新加的文件删掉 */
    const clean = () => me.p4(['revert', '-w', '//...'])
    await fn({ ...api, p4, me, mate, dir, project, script, turn, say, allOk, notes, clean })
  }
  await runShard(name, run, { env })
}
