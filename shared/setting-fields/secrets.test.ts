import assert from 'node:assert/strict'
import test from 'node:test'
import { replacesSecret } from './secrets.ts'

test('存着密钥的框里：刚敲几个字不算换新的，粘贴的马上算；离开输入框时短的也算，空的不算', () => {
  assert.deepEqual(
    ['', 's', '  sk-xxxx ', 'sk-xxxxx'].map((v) => replacesSecret(v)),
    [false, false, false, true],
  )
  assert.deepEqual(
    ['', '  ', 'abc'].map((v) => replacesSecret(v, true)),
    [false, false, true],
  )
})
