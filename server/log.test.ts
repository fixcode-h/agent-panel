import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isBrokenWrite } from './log.ts'

const err = (code: string, syscall?: string) => Object.assign(new Error(code), { code, syscall })

test('管道 / 连接断开后的写入失败不让服务退出（Windows 报 write EOF）', () => {
  assert.equal(isBrokenWrite(err('EOF', 'write')), true)
  assert.equal(isBrokenWrite(err('EPIPE', 'write')), true)
  assert.equal(isBrokenWrite(err('ECONNRESET', 'write')), true)
})

test('别的异常照常退出', () => {
  assert.equal(isBrokenWrite(err('ENOENT', 'open')), false)
  assert.equal(isBrokenWrite(err('EOF', 'read')), false)
  assert.equal(isBrokenWrite(new TypeError('x is undefined')), false)
  assert.equal(isBrokenWrite(undefined), false)
})
