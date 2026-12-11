import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FrpConfig } from './schema.ts'
import {
  FRP_SHA256,
  FRP_VERSION,
  TOKEN_ENV,
  configError,
  defaultMappings,
  frpAsset,
  frpcConfig,
  frpcEvent,
  frpcMappingOf,
  frpsConfig,
  frpsDiff,
  mappingError,
  parseFrpsToml,
  rdpFile,
  securityRules,
} from './config.ts'

const cfg = (over: Partial<FrpConfig> = {}) =>
  FrpConfig.parse({ host: '47.98.1.2', mappings: defaultMappings(33890), ...over })

test('frp：每个平台的发布包都有写死的校验值', () => {
  for (const [os, arch] of [
    ['win32', 'x64'],
    ['linux', 'x86_64'],
    ['linux', 'aarch64'],
    ['darwin', 'arm64'],
  ]) {
    const a = frpAsset(os, arch)!
    assert.ok(a.url.includes(`v${FRP_VERSION}`))
    assert.match(FRP_SHA256[a.name], /^[0-9a-f]{64}$/)
  }
  assert.equal(frpAsset('linux', 'mips'), undefined)
})

test('frp：frpc 配置里令牌是环境变量模板，不落明文；默认一条远程桌面', () => {
  const text = frpcConfig(cfg())
  assert.ok(text.includes(`auth.token = "{{ .Envs.${TOKEN_ENV} }}"`))
  assert.ok(text.includes('localPort = 3389'))
  assert.ok(text.includes('remotePort = 33890'))
  assert.ok(text.includes('name = "agent-panel-m-rdp"'))
  // 端口不在段里的映射不写进去
  const bad = cfg({ mappings: [{ ...defaultMappings(33890)[0], remotePort: 40000 }] })
  assert.ok(!frpcConfig(bad).includes('remotePort = 40000'))
  assert.ok(mappingError(bad.mappings[0], bad))
})

test('frp：frps 配置只放行端口段，读回来能解析，对比出改了哪些', () => {
  const c = cfg()
  const text = frpsConfig(c, 'tok-abcdef123456')
  assert.ok(text.includes('allowPorts = [{ start = 33890, end = 33899 }]'))
  assert.ok(text.includes('transport.tls.force = true'))
  const p = parseFrpsToml(text)
  assert.deepEqual(p, { bindPort: 7000, portStart: 33890, portEnd: 33899, tls: true, token: 'tok-abcdef123456' })
  const same = frpsDiff(c, 'tok-abcdef123456', { text, version: FRP_VERSION })
  assert.equal(same.changed, false)
  assert.equal(same.uploadBinary, false)
  const wider = frpsDiff({ ...c, portEnd: 33909 }, 'new-token-99999999', { text, version: '0.61.1' })
  assert.deepEqual(
    wider.rows.filter((r) => r.changed).map((r) => r.key),
    ['ports', 'token', 'version'],
  )
  assert.equal(wider.uploadBinary, true)
  assert.ok(wider.newRules.some((r) => r.includes('33890–33909')))
  // 没装过：全部算新的
  assert.equal(frpsDiff(c, 'x', { text: '', version: '' }).missing, true)
})

test('frp：安全组规则，连接端口对所有地址开，映射端口段按访问来源', () => {
  const rules = securityRules(cfg({ sourceCidr: '1.2.3.4/32' }))
  assert.deepEqual(
    rules.map((r) => [r.protocol, r.portRange, r.cidr]),
    [
      ['tcp', '7000/7000', '0.0.0.0/0'],
      ['tcp', '33890/33899', '1.2.3.4/32'],
    ],
  )
})

test('frp：配置检查、frpc 日志归类、.rdp 文件', () => {
  assert.ok(configError(cfg({ host: '' })))
  assert.ok(configError(cfg({ bindPort: 33891 })))
  assert.equal(configError(cfg()), '')
  assert.equal(frpcEvent('2026-12-11 10:00:00.000 [I] [client/service.go:1] login to server success'), 'login')
  assert.equal(frpcEvent('[agent-panel-m-rdp] start proxy success'), 'ok')
  assert.equal(frpcMappingOf('[agent-panel-m-rdp] start proxy success'), 'rdp')
  assert.equal(frpcEvent('connect to server error: dial tcp 1.2.3.4:7000: i/o timeout'), 'unreachable')
  assert.equal(frpcEvent('login to the server failed: dial tcp: connection refused'), 'refused')
  assert.equal(frpcEvent("token in login doesn't match token from configuration"), 'auth')
  assert.equal(
    rdpFile('1.2.3.4', 33890),
    'full address:s:1.2.3.4:33890\r\nprompt for credentials:i:1\r\nadministrative session:i:0\r\n',
  )
})
