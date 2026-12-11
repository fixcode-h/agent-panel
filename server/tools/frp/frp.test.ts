import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pctEncode, signedQuery } from './aliyun-api.ts'
import { parseLockout, parseRegValue } from './rdp-check.ts'
import { deployScript } from './deploy.ts'

test('阿里云签名：和官方文档的示例一致', () => {
  const q = signedQuery(
    {
      Timestamp: '2016-02-23T12:46:24Z',
      Format: 'XML',
      AccessKeyId: 'testid',
      Action: 'DescribeRegions',
      SignatureMethod: 'HMAC-SHA1',
      SignatureNonce: '3ee8c1b8-83d3-44af-a94f-4e0ad82fd6cf',
      Version: '2014-05-26',
      SignatureVersion: '1.0',
    },
    'testsecret',
  )
  assert.ok(q.startsWith(`Signature=${pctEncode('OLeaidS1JvxuMvnyHOwuJ+uX5qY=')}&`), q)
  assert.equal(pctEncode("a b*~!'()"), 'a%20b%2A~%21%27%28%29')
})

test('远程桌面检查：读注册表值和账户锁定阈值', () => {
  const out = '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\...\\RDP-Tcp\r\n    PortNumber    REG_DWORD    0xd3d\r\n'
  assert.equal(parseRegValue(out, 'PortNumber'), 3389)
  assert.equal(parseRegValue('    EditionID    REG_SZ    Professional', 'EditionID'), 'Professional')
  assert.equal(parseRegValue('', 'X'), undefined)
  assert.equal(parseLockout('Lockout threshold:                                    Never\r\n'), 0)
  assert.equal(parseLockout('Lockout threshold:                                    10\r\n'), 10)
  assert.equal(parseLockout('锁定阈值:                                             从不'), 0)
  assert.equal(parseLockout('nothing'), undefined)
})

test('部署脚本：令牌写进 600 的配置文件、先校验配置、端口被占用会报', () => {
  const s = deployScript({ bindPort: 7000, portStart: 33890, portEnd: 33899, tls: true }, 'tok', '/tmp/x')
  assert.ok(s.includes('chmod 600 /etc/agent-panel-frp/frps.toml'))
  assert.ok(s.includes('auth.token = "tok"'))
  assert.ok(s.includes('verify -c'))
  assert.ok(s.includes('AGENT_PANEL_ERR port-busy'))
  assert.ok(s.includes('install -m 755 /tmp/x'))
  // 同步时不上传程序
  assert.ok(
    deployScript({ bindPort: 7000, portStart: 33890, portEnd: 33899, tls: true }, 'tok', '').includes('test -x'),
  )
})
