#!/usr/bin/env node
// 假的 p4（单测用，server/vcs/fixtures/fake-p4.ts 放到 PATH 里）：只认签出、改名、删除用到的几条命令，回的话照真的 p4 2025.1 抄
// （can't … 写在 stdout、退出码 0；add 认原样的文件名，别的命令认转义过的）。server/vcs/real-p4.test.ts 拿同一串命令和真的逐字对照：
// 在这里加一种回法，就在那串命令里加一步，别凭印象写。
// 状态在 FAKE_P4_STATE 指的 JSON 里：{ root, down, hang, nocase, depot: { 本地路径: 1，最新一版是删除的写 'gone' }, opened: { 本地路径: { action, change, from, to } }, calls }
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

const stateFile = process.env.FAKE_P4_STATE
const state = JSON.parse(readFileSync(stateFile, 'utf8'))
const args = process.argv.slice(2)
// p4 set 只读本机设置，不连服务器
if (args[0] === 'set') process.exit(0)
state.calls.push(args)
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 1))
save()
if (state.down) {
  console.error('Perforce client error:\n\tConnect to server failed; check $P4PORT.\n\tTCP connect to p4:1666 failed.')
  process.exit(1)
}
// 服务器收了连接不回话：一直挂着，等调用方超时结束它
if (state.hang) await new Promise((r) => setTimeout(r, 60_000))

const [verb, ...rest] = args[0] === '-ztag' ? args.slice(1) : args
let change = 'default'
let fields = []
const flags = new Set()
const files = []
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '-c') change = rest[++i]
  else if (rest[i] === '-T') fields = rest[++i].split(',')
  else if (rest[i].startsWith('-')) flags.add(rest[i])
  else files.push(rest[i])
}
const esc = (s) => s.replace(/[%@#*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
const unesc = (s) => s.replace(/%(40|23|2A|25)/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
const { depot, opened, root } = state
const depotOf = (f) => `//depot${esc(f.slice(root.length))}`
const err = (s) => console.error(s)
const say = (s) => console.log(s)
/** 参数对应哪些本地文件：dir/... 是下面全部认识的 */
const match = (raw) => {
  const plain = verb === 'add' ? raw : unesc(raw)
  const f = plain.startsWith('//depot') ? root + plain.slice(7) : plain
  if (!f.endsWith('/...')) return [f]
  const dir = f.slice(0, -3)
  return [...new Set([...Object.keys(depot), ...Object.keys(opened)])].filter((x) => x.startsWith(dir))
}

/** 已经打开着的再开一次：同一种动作说 currently opened；要换变更列表、换动作都不肯 */
const opens = { edit: /^edit$/, add: /add$/, delete: /^delete$/ }
function already(f, o) {
  if (!opens[verb].test(o.action))
    say(
      `${depotOf(f)} - can't ${verb} (already opened for ${o.action})` +
        (verb === 'add' && depot[f] ? `\n... ${depotOf(f)} - warning: add of existing file` : ''),
    )
  else if (o.change !== change)
    say(
      `${depotOf(f)} - can't change from ${o.change === 'default' ? 'default change' : `change ${o.change}`} - use 'reopen'`,
    )
  else say(`${depotOf(f)}#1 - currently opened for ${o.action}`)
}

/** 每条命令对一个文件做什么；raw 是参数原文 */
const verbs = {
  fstat(f, o) {
    if (!depot[f] && !o) return err(`${f} - no such file(s).`)
    const other = o?.from ?? o?.to
    const all = [
      `... depotFile ${depotOf(f)}`,
      ...(other ? [`... movedFile ${depotOf(other)}`] : []),
      `... clientFile ${f}`,
      ...(depot[f] ? [`... headAction ${depot[f] === 'gone' ? 'delete' : 'add'}`, '... headType text'] : []),
      ...(depot[f] ? ['... headRev 1'] : []),
      // 改名来的：have 是原来那个文件的
      ...(depot[f] || o?.from ? ['... haveRev 1'] : []),
      ...(o ? [`... action ${o.action}`, `... change ${o.change}`] : []),
    ]
    say([...all.filter((l) => fields.includes(l.split(' ')[1])), ''].join('\n'))
  },
  edit(f, o) {
    if (o) return already(f, o)
    if (!depot[f]) return err(`${f} - file(s) not on client.`)
    opened[f] = { action: 'edit', change }
    if (existsSync(f)) chmodSync(f, 0o644)
    say(`${depotOf(f)}#1 - opened for edit`)
  },
  add(f, o) {
    if (/[%@#*]/.test(f) && !flags.has('-f')) {
      err(`The file named '${f}' contains wildcards [@#%*].`)
      err("Can't add filenames with wildcards [@#%*] in them.\nUse -f option to force add.")
      process.exitCode = 1
    } else if (flags.has('-d') && o?.from) {
      // 把改名拆成「新增 + 删除」
      opened[f] = { action: 'add', change: o.change }
      opened[o.from] = { action: 'delete', change: o.change }
      say(`${depotOf(f)}#1 - reopened for add\n${depotOf(o.from)}#1 - reopened for delete`)
      if (!existsSync(f)) {
        err(`chmod: ${f}: No such file or directory`)
        process.exitCode = 1
      }
    } else if (o) already(f, o)
    else if (depot[f] === 1) say(`${depotOf(f)} - can't add existing file`)
    else {
      opened[f] = { action: 'add', change }
      say(`${depotOf(f)}#1 - opened for add`)
    }
  },
  revert(f, o) {
    if (!o) return err(`${f} - file(s) not opened on this client.`)
    // -a 只退没改过的（inDepot 放进来的内容是 old），别的一声不吭
    if (flags.has('-a') && !(o.action === 'edit' && readFileSync(f, 'utf8') === 'old')) return
    if (o.to) return say(`${depotOf(f)}#1 - has been moved, not reverted`)
    // 新加的取消时说的是 abandoned
    const done = o.action === 'add' ? 'abandoned' : flags.has('-k') ? 'cleared' : 'reverted'
    if (o.from) {
      delete opened[o.from]
      say(`${depotOf(o.from)}#1 - was move/delete, ${done}`)
    }
    delete opened[f]
    say(`${depotOf(f)}#${depot[f] ? 1 : 'none'} - was ${o.action}, ${done}`)
  },
  delete(f, o) {
    if (o) return already(f, o)
    if (!depot[f]) return err(`${f} - file(s) not on client.`)
    opened[f] = { action: 'delete', change }
    say(`${depotOf(f)}#1 - opened for delete`)
  },
}

function move(fromSpec, toSpec) {
  const [from, to] = [unesc(fromSpec), unesc(toSpec)]
  const dir = from.endsWith('/...')
  for (const f of match(fromSpec)) {
    const o = opened[f]
    if (!o) continue
    const dest = dir ? to.slice(0, -4) + f.slice(from.length - 4) : to
    if (/delete/.test(o.action)) say(`${depotOf(f)} - can't move (already opened for ${o.action})`)
    else if (opened[dest] || (state.nocase && dest.toLowerCase() === f.toLowerCase()))
      say(`${depotOf(dest)} - can't move to an existing file`)
    else if (depot[dest]) say(`${depotOf(dest)} - is synced; use -f to force move`)
    else {
      opened[dest] = o.action === 'add' ? o : { action: 'move/add', change: o.change, from: o.from ?? f }
      delete opened[f]
      if (o.action === 'edit') opened[f] = { action: 'move/delete', change: o.change, to: dest }
      else if (o.from) opened[o.from].to = dest
      say(`${depotOf(dest)}#1 - moved from ${depotOf(f)}#1`)
    }
  }
}

if (verb === 'move') {
  if (match(files[0]).some((f) => opened[f])) move(...files)
  else err(`${files[0]} - file(s) not opened on this client.`)
} else
  for (const raw of files) {
    const hit = match(raw)
    if (!hit.length) err(`${raw} - ${verb === 'fstat' ? 'no such file(s)' : 'file(s) not opened on this client'}.`)
    for (const f of hit)
      if (f.startsWith(`${root}/`)) verbs[verb](f, opened[f])
      else {
        err(`Path '${f}' is not under client's root '${root}'.`)
        process.exitCode = 1
      }
  }
save()
