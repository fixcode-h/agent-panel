// 按要改的文件取出相关的项目教训（docs/lessons/*.md），只输出命中的分片，省得每次通读。
// 默认一条一行：编号、标题、规则的第一句。教训只增不减，以前直接吐全文，查一个热门文件一次两万多字（2026-12-23 改）。
// 用法：node scripts/lessons.mjs                 按 git 里未提交的改动列
//       node scripts/lessons.mjs <文件> [...]     按给出的文件列（还没动手时用）
//       node scripts/lessons.mjs data#3 ui#12     看这几条的全文（编号就是上面列出来的）
//       node scripts/lessons.mjs --full [文件...]  命中的全部给全文
//       node scripts/lessons.mjs --list           全部分片，只列标题
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(root, 'docs/lessons')

/** 分片开头 `paths: a, b/**` 写的范围转成正则；`**` 跨目录，`*` 不跨 */
export const globToRegExp = (g) =>
  new RegExp(
    '^' +
      g
        .trim()
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\/?/g, '\u0000')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '[^/]')
        // oxlint-disable-next-line no-control-regex -- 故意匹配控制字符（ANSI 转义序列、不可见字符）
        .replace(/\u0000/g, '.*') +
      '$',
  )

export function readShards() {
  return readdirSync(dir)
    .filter((n) => n.endsWith('.md') && n !== 'README.md')
    .map((n) => {
      const text = readFileSync(path.join(dir, n), 'utf8').replace(/\r\n/g, '\n')
      const m = text.match(/^---\npaths:\s*(.+)\n---\n/)
      const globs = m
        ? m[1]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : []
      return { name: n, text, body: m ? text.slice(m[0].length).trim() : text.trim(), globs }
    })
}

/** 一个分片里的各条：编号从 1 起（按文件里的顺序），text 是这一条的全文 */
export const lessonsOf = (shard) =>
  shard.body
    .split(/^(?=## )/m)
    .filter((b) => b.startsWith('## '))
    .map((b, i) => ({
      id: `${shard.name.replace(/\.md$/, '')}#${i + 1}`,
      title: b.slice(3).split('\n', 1)[0].trim(),
      rule: firstSentence(b.match(/^- 规则：(.+)$/m)?.[1] ?? ''),
      // 一条标题下写了好几条规则的（task-export 有 11 条），只露第一条时要说还有，不然看着像已经看全了
      more: Math.max(0, (b.match(/^- 规则：/gm) ?? []).length - 1),
      text: b.trim(),
    }))

/** 规则的第一句：到第一个句号或分号为止，太长就截断 */
const RULE_MAX = 80
function firstSentence(s) {
  const one = s.split(/(?<=[。；])/)[0].replace(/[。；]$/, '')
  return one.length > RULE_MAX ? `${one.slice(0, RULE_MAX - 1)}…` : one
}

/** 命中得太多（一次改了一大片）时连那一句也不带，只列标题，要看哪条再按编号展开 */
const BRIEF_MAX = 60

/** 默认输出：一个分片一段，一条一行 */
export function briefText(shards) {
  const all = shards.map((s) => ({ s, items: lessonsOf(s) }))
  const total = all.reduce((n, x) => n + x.items.length, 0)
  const withRule = total <= BRIEF_MAX
  return [
    `${total} 条相关的教训，每条只写了${withRule ? '标题和规则的第一句' : '标题'}。和这次改动沾边的看全文再动手：node scripts/lessons.mjs <编号...>（例如 ${all[0].items[0].id}）`,
    ...all.map(({ s, items }) =>
      [
        `\ndocs/lessons/${s.name}`,
        ...items.map(
          (x) =>
            `- ${x.id} ${x.title}${withRule && x.rule ? ` — ${x.rule}` : ''}${x.more ? `（另有 ${x.more} 条规则）` : ''}`,
        ),
      ].join('\n'),
    ),
  ].join('\n')
}

/** 编号的写法：分片名#第几条（分片名带不带 .md 都认） */
const ID = /^([\w-]+)(?:\.md)?#(\d+)$/

/** 按编号取全文；没有这一条的单独说 */
export function fullText(ids, shards) {
  const byId = new Map(shards.flatMap(lessonsOf).map((x) => [x.id, x]))
  return ids
    .map((raw) => {
      const id = raw.replace(ID, '$1#$2')
      const x = byId.get(id)
      return x
        ? `<!-- docs/lessons/${id.split('#')[0]}.md -->\n${x.text}`
        : `没有 ${raw} 这一条：先不带编号跑一遍看有哪些。`
    })
    .join('\n\n')
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const full = process.argv.includes('--full')
  const args = process.argv.slice(2).filter((a) => a !== '--full')
  const shards = readShards()

  if (args.includes('--list')) {
    for (const s of shards) {
      console.log(`docs/lessons/${s.name}`)
      for (const x of lessonsOf(s)) console.log(`  - ${x.id} ${x.title}`)
    }
    process.exit(0)
  }
  const ids = args.filter((a) => ID.test(a))
  if (ids.length) {
    console.log(fullText(ids, shards))
    if (ids.length === args.length) process.exit(0)
    console.log('')
  }

  let files = args.filter((a) => !ID.test(a)).map((f) => path.relative(root, path.resolve(f)).replaceAll('\\', '/'))
  if (!files.length) {
    const out = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' })
    files = out
      .split('\n')
      .filter(Boolean)
      .map((l) => l.slice(3).split(' -> ').pop())
  }
  if (!files.length) {
    console.log('没有改动的文件。给出要改的文件，或用 --list 看全部标题。')
    process.exit(0)
  }

  const hit = shards.filter((s) => s.globs.some((g) => files.some((f) => globToRegExp(g).test(f))))
  if (!hit.length) {
    console.log(`这些文件没有对应的教训（${files.length} 个文件）。`)
    process.exit(0)
  }
  if (full) for (const s of hit) console.log(`<!-- docs/lessons/${s.name} -->\n${s.body}\n`)
  else console.log(briefText(hit))
}
