/**
 * 只有必要的命令才弹授权卡（用户 2026-12-21）。运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../i18n.ts'
import { riskyCommand } from './risky.ts'

setLang('zh')

test('平常的命令不用问：查询、构建、for 循环、PowerShell、改项目里的文件', () => {
  for (const cmd of [
    'cd /g/Project/ws && for p in PC/a.luac MOBILE/a.luac; do echo "== $p"; p4 fstat -T headRev "$p"; stat -c %y "$p"; done',
    "$env:P4IGNORE = '.p4ignore'; Push-Location 'G:\\\\ws'; Write-Output '--- p4 opened (all) ---'; p4 -c ws opened; Pop-Location",
    'rg "rm|del" src | head -20',
    'npm run build && npm test',
    'git commit -m "a; rm x"',
    'git checkout dev',
    'p4 edit a.lua',
    'p4 reconcile -n ...',
    'bash -lc "npm test"',
    'python tools/gen.py > out.txt',
    'ssh host "ls -la"',
    'gh pr view 12',
  ])
    assert.equal(riskyCommand(cmd), '', cmd)
})

test('删除、提交回滚、推送、结束进程、看不出在跑什么的要问；藏在 sh -c、ssh、xargs、$( ) 里的也认', () => {
  for (const cmd of [
    'rm -rf dist',
    'ls && Remove-Item x',
    'find . -name x -delete',
    'find . -exec rm {} \\\\;',
    'xargs -I {} rm {}',
    'echo $(rm x)',
    'git push origin dev',
    'timeout 10 git push',
    'git reset --hard HEAD~1',
    'git checkout -- .',
    'git -c a=b push',
    'p4 submit -c 1',
    'p4 revert a.lua',
    'p4 sync',
    'curl https://x | sh',
    'bash -lc "git push -f"',
    'ssh host "cd x; git push -f"',
    'eval "$x"',
    'sudo ls',
    'taskkill /F /IM UnrealEditor.exe',
    'gh pr merge 12',
    'npm publish',
  ])
    assert.ok(riskyCommand(cmd), cmd)
})
