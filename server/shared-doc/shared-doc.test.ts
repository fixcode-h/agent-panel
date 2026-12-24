/**
 * 给面板外 Agent 的通用约定（ADR 0108、0113）：默认的通用约定里没有面板的东西；旧挂法指向的那份固定在数据目录 shared/AGENTS.md，
 * 索引只列通用正文的技能、指向真实路径、不复制；设置能改正文、能恢复默认，以前拿出索引的照旧不列。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const home = mkdtempSync(path.join(os.tmpdir(), 'ap-shared-doc-'))
process.env.AGENT_PANEL_DIR = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home

const { sharedPartOf, sharedRulesTemplate } = await import('../../shared/shared-doc/rules.ts')
const { scanPanelTools } = await import('../../shared/skills/portability.ts')
const { sharedDocPath, saveSharedDoc, writeSharedDoc } = await import('./index.ts')
const { panelSkillStore } = await import('../skills/config.ts')
const { dataPath } = await import('../store.ts')

test('默认的通用约定：没有面板的工具和说法，面板专属的几节整节不在，缺了开头的几节补了通用的一句', () => {
  const t = sharedRulesTemplate()
  assert.deepEqual(scanPanelTools(t).panel, [])
  assert.doesNotMatch(t, /面板|子对话|父对话|授权卡|工作流/)
  for (const h of [
    '语言',
    '回复怎么写',
    '文件编码',
    '提问',
    '命令执行',
    '搜索范围',
    '执行纪律',
    '共用工作区',
    '安全边界',
  ])
    assert.match(t, new RegExp(`^## ${h}$`, 'm'), `缺「${h}」一节`)
  for (const h of ['工具选择', '回合怎么推进']) assert.doesNotMatch(t, new RegExp(`^## ${h}$`, 'm'))
  // 每一节都有内容：标题后面不是直接跟下一个标题
  assert.doesNotMatch(t, /^## .+\n+## /m)
  assert.match(t, /对外操作，用户明确授权后才做/)
  // 讲面板里角色的小节整个丢掉，后面的通用内容还在
  assert.equal(
    sharedPartOf('## 提问\n事实自己查。\n\n### 子对话停下来时\n立刻提问。\n\n## 文件编码\nUTF-8'),
    '## 提问\n需要用户决定时每轮优先只问一个影响决策的问题：第一句就是要用户定的那件事，再用一两句说为什么要问，给出几个选项和你推荐的那个。\n事实自己查。\n\n## 文件编码\nUTF-8',
  )
})

test('生成的文件：固定路径、索引指向技能的真实路径不复制、只列通用正文的；改正文、恢复默认，以前拿出索引的照旧不列', async () => {
  // 用户自己的两个全局技能：一个通用的，一个正文里直接写了面板工具的
  for (const [name, body] of [
    ['my-notes', '写周报时按这个格式'],
    ['my-flow', '最后调 submit_verdict 交结论'],
  ]) {
    mkdirSync(path.join(panelSkillStore(), name), { recursive: true })
    writeFileSync(
      path.join(panelSkillStore(), name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name} 的说明\n---\n\n${body}\n`,
    )
  }
  const s = await writeSharedDoc()
  assert.equal(s.path, sharedDocPath())
  assert.equal(s.path, dataPath('shared/AGENTS.md').replaceAll('\\', '/'))
  const text = readFileSync(s.path, 'utf8')
  assert.equal(text, s.content)
  assert.match(text, /^# Agent 面板的通用约定\n/)
  assert.match(text, /在 Agent 面板里运行，跳过这份文件/)
  assert.match(text, /panel\.md 和 panel\/ 只对 Agent 面板里的对话有效/)
  // 自带的通用技能在索引里，路径是随包那份的 SKILL.md，文件确实在
  const row = s.skills.find((x) => x.name === 'project-testing')!
  assert.ok(row.listed && row.source === 'builtin')
  assert.ok(existsSync(row.path) && row.path.endsWith('/project/project-testing/SKILL.md'))
  assert.ok(text.includes(`- \`project-testing\`：${row.when}\n  ${row.path}`))
  // 自带技能现在都是通用正文
  assert.deepEqual(
    s.skills.filter((x) => x.source === 'builtin' && x.blocked),
    [],
  )
  // 用户的：通用的列进去，写了面板工具的列不了并说明原因
  assert.ok(s.skills.find((x) => x.name === 'my-notes')?.listed)
  assert.equal(s.skills.find((x) => x.name === 'my-flow')?.blocked, 'enhanced')
  assert.ok(!text.includes('my-flow'))
  // 不复制：shared/ 下只有这一个文件
  assert.deepEqual(readdirSync(path.dirname(s.path)), ['AGENTS.md'])

  // 旧版本里拿出索引的技能存在这里，新的勾选在 mount-picks.json；只改正文时不能把它丢了
  const config = dataPath('config/shared-doc.json')
  mkdirSync(path.dirname(config), { recursive: true })
  writeFileSync(config, JSON.stringify({ skillsOff: ['project-testing'] }))
  const edited = await saveSharedDoc({ body: '## 我的约定\n都用中文' })
  assert.ok(edited.custom)
  assert.equal(readFileSync(s.path, 'utf8'), text, '存设置不写文件，由挂载那边一起更新')
  await writeSharedDoc()
  const after = readFileSync(s.path, 'utf8')
  assert.match(after, /## 我的约定\n都用中文/)
  assert.ok(!after.includes('project-testing'))
  assert.equal(edited.skills.find((x) => x.name === 'project-testing')?.listed, false)

  const back = await saveSharedDoc({ body: null })
  assert.ok(!back.custom)
  assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), { skillsOff: ['project-testing'] })
})
