import assert from 'node:assert/strict'
import test from 'node:test'
import {
  blocksSend,
  inlineBytes,
  sendModeOf,
  textLike,
  chipTextOf,
  formatSize,
  itemPath,
  routeOf,
  sendAttachmentOf,
  sendAttachments,
  needPicks,
  withIntakePicks,
  type ItemLike,
} from './attachment-view.ts'
import { withAttachments } from './task.ts'

const item = (x: Partial<ItemLike> = {}): ItemLike => ({
  name: 'a.txt',
  mime: 'text/plain',
  size: 10,
  state: 'ready',
  ...x,
})

test('阈值分流、发送取哪份、拦发送和卡片显示', () => {
  // 只有图片拷一份，其它文件一律引用原路径；超过上传上限的图片也只引用
  assert.equal(routeOf({ name: 'a.png', mime: 'image/png', size: 10 }), 'copy')
  assert.equal(routeOf({ name: 'shot.jpg', mime: '', size: 10 }), 'copy')
  assert.equal(routeOf({ name: 'a.png', mime: 'image/png', size: 60 * 1024 * 1024 }), 'ref')
  assert.equal(routeOf({ name: '需求.md', mime: '', size: 10 }), 'ref')
  assert.equal(routeOf({ name: 'a.zip', mime: '', size: 0 }), 'ref')
  const source = '/home/me/需求.pdf'
  const copying = item({ source, state: 'copying' })
  assert.deepEqual(sendAttachmentOf(copying), {
    name: 'a.txt',
    path: source,
    size: 10,
    mime: 'text/plain',
    ref: true,
  })
  assert.equal(sendAttachmentOf(item({ source, state: 'ref' }))?.ref, true, '拷不了就降级成引用原路径')
  const done = { name: 'a.txt', path: '/data/uploads/1/a.txt', size: 10, mime: 'text/plain' }
  assert.deepEqual(sendAttachmentOf(item({ source, done, state: 'copied' })), done)
  // 卡片上显示 @路径和大小，引用卡片不换
  const shown = chipTextOf(item({ source: 'C:\\Users\\Me\\需求.pdf', size: 2048, state: 'copying' }))
  assert.equal(shown?.label, 'C:\\Users\\Me\\需求.pdf · 2 KB')
  assert.ok(shown?.status, '拷贝中要显示状态')
  assert.equal(chipTextOf(item({ quote: '一段话' })), undefined)
  // 没有原路径时用数据目录里的路径，最后退回文件名
  assert.equal(itemPath(item({ done: { name: 'b.txt', path: '/d/b.txt', size: 1, mime: '' } })), '/d/b.txt')
  assert.equal(itemPath(item()), 'a.txt')
  assert.equal(formatSize(512), '512 B')
  assert.equal(formatSize(2048), '2 KB')
  assert.equal(formatSize(3 * 1024 * 1024), '3.0 MB')
  // 没有路径的附件拦住发送；一批里只交出可发送的那些
  assert.equal(blocksSend(item({ state: 'locating' })), true)
  assert.equal(blocksSend(item({ state: 'uploading' })), true)
  // 引用卡片的原文还没传成文件时也要等
  assert.equal(blocksSend(item({ quote: '原文', state: 'uploading' })), true)
  const ready = { name: 'b.txt', path: '/d/b.txt', size: 1, mime: '' }
  assert.equal(blocksSend(item({ done: ready, state: 'ready' })), false)
  assert.deepEqual(
    sendAttachments([
      item({ done: ready, state: 'ready' }),
      item({ state: 'locating' }),
      item({ source: '/x/b.txt', state: 'copying' }),
    ]).map((a) => a.path),
    ['/d/b.txt', '/x/b.txt'],
  )
})

test('插件认领的卡片（视频）：发送时换成插件里选好的附件（帧图片），文字里原位换掉，Agent 拿到的是帧路径', () => {
  const frames = [
    { name: 'v-00m01.0s.png', path: '/data/video-frames/k/a.png', size: 5, mime: 'image/png' },
    { name: 'v-00m02.0s.png', path: '/data/video-frames/k/b.png', size: 6, mime: 'image/png' },
  ]
  const video = item({
    name: 'v.mp4',
    mime: 'video/mp4',
    source: '/videos/v.mp4',
    state: 'ref',
    done: { name: 'v.mp4', path: '/videos/v.mp4', size: 10, mime: 'video/mp4', ref: true },
    intake: 'video:frames',
  })
  // 没选帧：不发视频，也不当成在上传拦着；发送前要先选帧
  assert.deepEqual(sendAttachments([video]), [])
  assert.equal(blocksSend(video), false)
  assert.equal(needPicks(video), true)
  // 状态由认领它的插件给；插件没给（关掉了）时照普通附件显示
  assert.equal(chipTextOf(video, '点击选帧')?.status, '点击选帧')
  assert.equal(chipTextOf(video)?.status, '引用路径')
  const picked = { ...video, picks: frames }
  assert.equal(needPicks(picked), false)
  assert.equal(chipTextOf(picked, '2 帧')?.status, '2 帧')
  assert.deepEqual(sendAttachments([picked]), frames)
  const text = withIntakePicks('看看 [文件:v.mp4] 哪里不对', [picked])
  assert.equal(text, '看看 [图片:v-00m01.0s.png] [图片:v-00m02.0s.png] 哪里不对')
  const prompt = withAttachments(text, sendAttachments([picked]))
  assert.equal(prompt, '看看 /data/video-frames/k/a.png /data/video-frames/k/b.png 哪里不对')
  assert.ok(!prompt.includes('v.mp4'))
})

test('发全文还是只发路径：按设置的大小，只对文本文件', () => {
  const kb = 1024
  assert.equal(inlineBytes({ inlineFileKB: 64 }), 64 * kb)
  assert.equal(inlineBytes(null), 64 * kb, '没有设置时按默认 64 KB')
  assert.equal(sendModeOf({ name: '大世界NPC玩法存储系统.md', mime: '', size: 9112 }, 64 * kb), 'content')
  assert.equal(sendModeOf({ name: 'a.lua', mime: '', size: 64 * kb }, 64 * kb), 'content', '正好等于上限也发全文')
  assert.equal(sendModeOf({ name: 'a.lua', mime: '', size: 64 * kb + 1 }, 64 * kb), 'path')
  assert.equal(sendModeOf({ name: 'a.txt', mime: 'text/plain', size: 10 }, 0), 'path', '0 表示一律只发路径')
  assert.equal(sendModeOf({ name: 'a.pdf', mime: '', size: 10 }, 64 * kb), 'path', '二进制只发路径')
  assert.equal(sendModeOf({ name: 'a.png', mime: 'image/png', size: 10 }, 64 * kb), 'path', '图片走图片的路')
  assert.equal(sendModeOf({ name: 'x.md', mime: 'text/markdown', size: 10, quote: '原文' }, 64 * kb), 'path')
  assert.equal(textLike({ name: 'Map.umap', mime: '' }), false)
  assert.equal(textLike({ name: 'no-ext', mime: '' }), true)
  assert.equal(textLike({ name: 'a.bin', mime: 'application/octet-stream' }), false)
  // 卡片上写明
  const ref = { name: 'a.md', mime: '', size: 10, state: 'ref' as const, source: '/x/a.md' }
  assert.equal(chipTextOf(ref, undefined, 64 * kb)?.status, '发全文')
  assert.equal(chipTextOf({ ...ref, size: 100 * kb }, undefined, 64 * kb)?.status, '只发路径')
  assert.equal(chipTextOf({ ...ref, state: 'locating' }, undefined, 64 * kb)?.status, '查找中')
})

test('附件全文跟在要求后面，围栏不会被内容里的反引号提前关掉', () => {
  const out = withAttachments('看 [文件:a.md]', [
    { name: 'a.md', path: '/p/a.md', size: 5, mime: '', ref: true, content: '# 标题\n```lua\nx=1\n```\n' },
    { name: 'b.pdf', path: '/p/b.pdf', size: 5, mime: '', ref: true },
  ])
  assert.ok(out.startsWith('看 /p/a.md'))
  assert.ok(out.includes('- b.pdf：/p/b.pdf（本机绝对路径）'))
  assert.ok(out.includes('## 附件全文'))
  assert.ok(out.includes('### /p/a.md\n````md\n# 标题\n```lua\nx=1\n```\n````'))
  // 没引用到的带全文的文件：列表里标「全文附在下面」
  const rest = withAttachments('看看', [{ name: 'c.txt', path: '/p/c.txt', size: 2, mime: '', content: 'hi' }])
  assert.ok(rest.includes('- c.txt：/p/c.txt（全文附在下面，不用再读）'))
  assert.ok(rest.endsWith('### /p/c.txt\n```txt\nhi\n```'))
})
