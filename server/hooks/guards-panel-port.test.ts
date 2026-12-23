/**
 * 面板接口守卫：Agent 用命令访问面板自己正在用的端口时拦下（ADR 0011 的 2026-12-23 更新）。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-port-'))
process.env.AGENT_PANEL_DATA = dir
process.env.PORT = '8787'
const { panelPortDeny } = await import('./guards-panel-port.ts')
const { hookOptions } = await import('./dispatch.ts')
const { Task, ProjectInput } = await import('../../shared/schema.ts')

const sh = (command: string) => ({
  tool: { kind: 'shell' as const, name: 'Bash', input: { command }, path: '', paths: [] },
})
const deny = (command: string) => panelPortDeny(sh(command))

/** 一行一条，⏎ 是换行 */
const lines = (s: string) =>
  s
    .trim()
    .split('\n')
    .map((x) => x.replaceAll('⏎', '\n'))

const BLOCK = String.raw`
curl -X PUT http://127.0.0.1:8787/api/away -H 'content-type: application/json' -d '{"on":true}'
curl -s localhost:8787/api/tasks | jq .
curl --url=http://localhost:8787/api/away
curl -s "http://[::1]:8787/api/away"
cd web && curl.exe http://LOCALHOST:8787/
x=$(curl -s "http://localhost:8787/api/tasks"); echo "$x"
BASE=http://127.0.0.1:8787; curl -s "$BASE/api/away"
PORT=8787 && curl "http://localhost:$PORT/api/away"
bash -c "curl http://127.0.0.1:8787/api/away"
wget -qO- http://127.0.0.1:8787/api/away
curl -sSO http://127.0.0.1:8787/api/data/export
curl -O http://127.0.0.1:8787/api/data/export
irm http://localhost:8787/api/away -Method Put -Body '{"on":true}'
$r = Invoke-WebRequest -Uri "http://127.0.0.1:8787/api/away"
$b = 'http://127.0.0.1:8787'; irm ($b + "/api/away")
powershell -NoProfile -Command "Invoke-RestMethod http://localhost:8787/api/away"
(New-Object System.Net.WebClient).DownloadString('http://127.0.0.1:8787/api/away')
python -c "import requests; requests.put('http://127.0.0.1:8787/api/away', json={'on': True})"
python3 - <<'PY'⏎import urllib.request⏎urllib.request.urlopen('http://127.0.0.1:8787/api/away')⏎PY
python -c "import http.client as h; c=h.HTTPConnection('127.0.0.1', 8787); c.request('GET','/api/away')"
node -e "fetch('http://localhost:8787/api/away',{method:'PUT',body:'{}'})"
node -e "const port=8787;fetch(${'`'}http://localhost:${'$'}{port}/api/away${'`'})"
node -e "require('http').request({host:'127.0.0.1',port:8787,path:'/api/away',method:'PUT'}).end()"
`

const PASS = String.raw`
curl http://127.0.0.1:18787/api/away
curl http://localhost:5173/
curl https://example.com:8787/api/away
curl -d '{"url":"http://127.0.0.1:8787/x"}' https://example.com/hook
curl -e http://127.0.0.1:8787/ https://example.com/
curl "$BASE/api/away"
curl -s http://127.0.0.1:8787/api/mcp/ask/tok -d '{}'
curl -s http://127.0.0.1:8787/api/plugins/mcp/tok -d '{}'
echo "打开 http://127.0.0.1:8787 看效果"
rg -n "127.0.0.1:8787" docs
git commit -m "修复: curl http://127.0.0.1:8787/api/away 打不开"
cat > a.md <<'EOF2'⏎curl http://127.0.0.1:8787/api/away⏎EOF2
python -c "print('http://127.0.0.1:8787')"
node -e "fetch('http://localhost:3000/api')"
node -e "require('http').request({host:'10.0.0.8',port:8787,path:'/'}).end()"
ssh box "curl http://localhost:8787/api/health"
docker exec web sh -c "curl http://localhost:8787/health"
PORT=8787 npm run dev
netstat -ano | findstr 8787
`

test('面板接口守卫：命令里明写着访问面板端口的都拦，别的端口、别的机器、只是提到的不拦', () => {
  for (const c of lines(BLOCK)) assert.match(deny(c), /^【面板】/, `该拦：${c}`)
  assert.match(deny(`curl http://${hostname()}:8787/api/away`), /^【面板】/, '本机名')
  for (const c of lines(PASS)) assert.equal(deny(c), '', `不该拦：${c}`)
})

test('面板接口守卫：拦下时按访问的是什么指路；端口按面板实际用的认', () => {
  // 替用户回答授权卡和提问（任务页的和其他会话的）、打开「我不在」：只能用户自己点
  const answer = `curl -X POST http://127.0.0.1:8787/api/tasks/t1/requests/r1 -d '{"behavior":"allow"}'`
  assert.match(deny(answer), /只能由用户自己在页面上点/)
  assert.match(deny('curl -X POST http://127.0.0.1:8787/api/asks/r1 -d @a.json'), /只能由用户自己在页面上点/)
  assert.match(deny('curl -X PUT http://127.0.0.1:8787/api/away -d @a.json'), /「我不在」只能由用户自己/)
  // 其余的指到面板动作
  assert.match(deny('curl http://127.0.0.1:8787/api/settings'), /app_actions[\s\S]*app_do/)
  assert.match(deny('curl http://127.0.0.1:8787/api/tasks'), /app_actions[\s\S]*app_do/)
  process.env.PORT = '9001'
  assert.equal(deny('curl http://127.0.0.1:8787/api/away'), '')
  assert.match(deny('curl http://127.0.0.1:9001/api/away'), /^【面板】/)
  process.env.PORT = '8787'
})

test('面板接口守卫：每轮默认装上，拦下时带「用户要求的就请用户放行」', async () => {
  const at = '2026-12-23T00:00:00.000Z'
  const o = await hookOptions({
    task: Task.parse({
      id: 't1',
      projectId: 'p1',
      title: 't',
      mode: 'chat',
      status: 'running',
      createdAt: at,
      updatedAt: at,
    }),
    project: { ...ProjectInput.parse({ name: 'p', path: dir }), id: 'p1' } as never,
    agent: { id: 'a1', name: '执行', origin: '' },
    agents: [],
    cliId: 'claude',
    cwd: dir,
    call: { agentId: 'a1', prompt: '', sessionKey: 'a1', orch: { helper: false, coordinator: false } } as never,
    mark: () => {},
  })
  const r = await o.onHook!('tool.before', sh(`curl -X PUT http://127.0.0.1:8787/api/away -d '{"on":true}'`))
  assert.equal(r.deny, true)
  assert.match(r.reason ?? '', /request_override（gate 填 "panel-port-guard"/)
})
