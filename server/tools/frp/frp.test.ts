import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pctEncode, signedQuery } from './aliyun-api.ts'
import { parseRegValue } from '../../exec/registry.ts'
import { parseLockout } from './rdp-check.ts'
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

test('frps 状态：解析查询脚本的输出（装着、跑着、在听），没开内存统计的大数当 0，日志去掉 journalctl 的提示行', async () => {
  const { confText, parseStatus, statusScript } = await import('./frps-status.ts')
  assert.match(statusScript(7000), /sport = :7000/)
  const out = [
    'BIN=1',
    'VER=0.72.0',
    'ACTIVE=active',
    'ENABLED=enabled',
    'SINCE=Fri 2026-12-11 09:12:40 CST',
    'MEM=18350080',
    'LISTEN=1',
    'UNAME=x86_64',
    'OS=Alibaba Cloud Linux 3.2104 U13.4 (OpenAnolis Edition)',
    'AGENT_PANEL_CONF',
    'bindPort = 7000',
    'AGENT_PANEL_LOG',
    '-- Logs begin at Thu 2026-12-10 --',
    '2026-12-11T09:12:40+0800 host systemd[1]: Started Agent Panel frps.',
  ].join('\n')
  const s = parseStatus(out, 1)
  assert.deepEqual(
    [s.installed, s.version, s.active, s.enabled, s.listening, s.memory, s.arch],
    [true, '0.72.0', 'active', true, true, 18350080, 'x86_64'],
  )
  assert.equal(s.since, 'Fri 2026-12-11 09:12:40 CST')
  // 服务器上的配置单独取出来比对，不混进状态和日志
  assert.equal(confText(out), 'bindPort = 7000')
  assert.deepEqual(s.log, ['2026-12-11T09:12:40+0800 host systemd[1]: Started Agent Panel frps.'])
  const stopped = parseStatus(
    out.replace('ACTIVE=active', 'ACTIVE=inactive').replace('MEM=18350080', 'MEM=18446744073709551615'),
  )
  assert.deepEqual([stopped.active, stopped.since, stopped.memory], ['inactive', '', 0])
  // 程序文件不在、或者没有版本记录：当成没装
  const none = parseStatus('BIN=0\nVER=\nACTIVE=inactive\nAGENT_PANEL_LOG\n-- No entries --')
  assert.deepEqual([none.installed, none.version, none.active, none.log], [false, '', '', []])
  // 输出开头被截掉（没有 BIN= 行）：当成查不到，不当成没装——以前因此清掉了部署记录
  const cut = parseStatus(out.slice(out.indexOf('LISTEN=')))
  assert.ok(cut.error)
  assert.equal(cut.installed, false)
})
