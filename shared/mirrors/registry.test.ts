import assert from 'node:assert/strict'
import test from 'node:test'
import { mirrorUrl, mirrorUrls, toMirror } from './registry.ts'

test('镜像：开着时镜像在前、官方兜底；关着只给官方；完整官方地址能换成镜像', () => {
  assert.deepEqual(mirrorUrls('npm', 'a/-/a-1.tgz', true), [
    'https://registry.npmmirror.com/a/-/a-1.tgz',
    'https://registry.npmjs.org/a/-/a-1.tgz',
  ])
  assert.deepEqual(mirrorUrls('npm', '/a', false), ['https://registry.npmjs.org/a'])
  assert.equal(
    mirrorUrl('ffmpeg-static', 'b6.0/ffmpeg-linux-x64.gz', true),
    'https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.0/ffmpeg-linux-x64.gz',
  )
  assert.equal(toMirror('npm', 'https://registry.npmjs.org/x', true), 'https://registry.npmmirror.com/x')
  assert.equal(toMirror('npm', 'https://example.com/x', true), 'https://example.com/x')
  assert.equal(toMirror('npm', 'https://registry.npmjs.org/x', false), 'https://registry.npmjs.org/x')
})
