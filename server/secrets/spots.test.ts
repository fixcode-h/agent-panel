import assert from 'node:assert/strict'
import test from 'node:test'
import { secretField } from './mcp.ts'
import { maskTexts, restoreTexts } from './spots.ts'

const RANDOM = 'Zm9yLXRlc3Q0MTIzNDU2Nzg5MGFi'
/** [原文, 页面上看到的]；一行里用空格分开的是一条启动命令的各个参数 */
const LINES: [string | string[], string | string[]][] = [
  [
    'npx -y mcp-server-postgres-v2-beta1@1.0.0 --max-tokens 4096',
    'npx -y mcp-server-postgres-v2-beta1@1.0.0 --max-tokens 4096',
  ],
  ['--api-key flag-secret-1 --key=inline-secret-2', '--api-key ••••et-1 --key=••••et-2'],
  ['--api-key ${API_KEY} --token-file ./token.txt', '--api-key ${API_KEY} --token-file ./token.txt'],
  ['--env=GITHUB_PAT=docker-secret-3', '--env=GITHUB_PAT=••••et-3'],
  // 忘了加引号，被拆成了几个参数
  ['--header Authorization: Bearer split-secret-4', '--header Authorization: Bearer ••••et-4'],
  [
    ['--header', 'X-Api-Key:tight-secret-5'],
    ['--header', 'X-Api-Key:••••et-5'],
  ],
  [
    ['sh', '-c', 'npx some-mcp --api-key shell-secret-6 --verbose'],
    ['sh', '-c', 'npx some-mcp --api-key ••••et-6 --verbose'],
  ],
  // 又转义过一层的 JSON
  [
    ['--config', '"{\\"apiKey\\":\\"json-secret-7\\",\\"region\\":\\"eu\\"}"'],
    ['--config', '"{\\"apiKey\\":\\"••••et-7\\",\\"region\\":\\"eu\\"}"'],
  ],
  [['Server=tcp:db,1433;User ID=sa;Password=with space 88;'], ['Server=tcp:db,1433;User ID=sa;Password=••••e 88;']],
  // 密钥末尾自己带着等号、冒号、空格，遮过以后也要切得一样
  ['--token c2VjcmV0LTk5OTk= --key a:b:c:d:e=', '--token ••••OTk= --key ••••d:e='],
  ['https://app:fake-word-10@db.example:8080/x', 'https://app:••••d-10@db.example:8080/x'],
  [
    'https://mcp.example/s/' + RANDOM + '/mcp?profile=dev&code=' + RANDOM,
    'https://mcp.example/s/••••MGFi/mcp?profile=dev&code=••••MGFi',
  ],
  [RANDOM, '••••MGFi'],
  [
    'git+https://github.com/some-org/some-repo.git@v1.2.3 localhost:3000 C:/Users/me/x',
    'git+https://github.com/some-org/some-repo.git@v1.2.3 localhost:3000 C:/Users/me/x',
  ],
]

test('启动参数、地址里只遮写着密钥的那一段，原样交回来换得回原文', () => {
  const list = (x: string | string[]) => (typeof x === 'string' ? x.split(' ') : x)
  for (const [raw, shown] of LINES) {
    const [from, to] = [list(raw), list(shown)]
    assert.deepEqual(maskTexts(from), to)
    assert.deepEqual(maskTexts(to), to, '遮过的再遮一遍还是一样')
    assert.deepEqual(restoreTexts(to, [from], '参数'), from)
  }
  // 没有名字的参数按位置对不准：末四位对不上就报错，不拿那个位置上的另一把
  assert.throws(() => restoreTexts(['some-mcp', '••••0000'], [['some-mcp', RANDOM]], '参数'), /「参数」/)
})

test('按名字认密钥：常见的简写、复数、带编号的都认，说密钥放在哪的和开关不认', () => {
  const secret = [
    ['DB_PWD', 'hunter-two'],
    ['API_KEYS', 'one,two'],
    ['TOKEN1', 'abc'],
    ['DB_PASSWORD', '12345678'],
    ['MSSQL', 'Server=db;Password=hunter-two;'],
    ['MCP_HEADERS', '{"X-Api-Key":"hunter-two"}'],
    ['BASE_URL', 'https://mcp.example/mcp?api_key=hunter-two'],
  ]
  const plain = [
    ['PWD', '/home/me/project'],
    ['SSH_KEY_PATH', '/home/me/.ssh/id_rsa'],
    ['TOKEN_FILE', './token'],
    ['MAX_TOKENS', '4096'],
    ['MCP_AUTH', 'oauth'],
    ['API_KEY', '${API_KEY}'],
    ['BASE_URL', 'https://mcp.example/mcp?mode=all'],
  ]
  for (const [k, v] of secret) assert.equal(secretField(k, v), true, k)
  for (const [k, v] of plain) assert.equal(secretField(k, v), false, k)
})
