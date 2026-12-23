/** 命令切段、取词和命令特征（shared/shell）：全面板共用的一份。运行：npm run test:unit */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { programName, shellParts, splitTop } from './parse.ts'
import { readOnlyCommand } from './read-only.ts'
import { hasTrait } from './traits/index.ts'

test('切段：引号里的分隔符不切；认不准时宽松切', () => {
  assert.deepEqual(shellParts('rg "A|B" src | head -5; echo "a && b"'), ['rg "A|B" src', 'head -5', 'echo "a && b"'])
  assert.deepEqual(shellParts('cd web && npm test 2>&1'), ['cd web', 'npm test 2>&1'])
  // 没配对的引号、命令替换：严格切法不认（undefined），宽松切法照旧按符号切
  assert.equal(splitTop('echo "a; b'), undefined)
  assert.equal(splitTop('echo $(date); ls'), undefined)
  assert.deepEqual(shellParts('echo $(date); ls'), ['echo $(date)', 'ls'])
})

test('程序名去掉目录、引号和 .exe', () => {
  assert.equal(programName('"C:\\Program Files\\Git\\bin\\GIT.EXE"'), 'git')
  assert.equal(programName('/usr/local/bin/python3'), 'python3')
  assert.equal(programName(undefined), '')
})

test('命令特征和只读：名单只登记一处；只读按引号切，放后台、转手执行的不算', () => {
  assert.ok(hasTrait('remove-item', 'delete') && hasTrait('pwsh', 'shell') && hasTrait('xargs', 'handoff'))
  assert.ok(!hasTrait('git', 'script', 'shell'))
  assert.equal(readOnlyCommand('rg "A|B" src | head -5'), true)
  assert.equal(readOnlyCommand('git log --oneline -5 && git status'), true)
  for (const cmd of ['ls & rm -rf x', 'nohup cat a.log', 'cat a | sh', 'ls `whoami`', 'rg x > out.txt'])
    assert.equal(readOnlyCommand(cmd), false, cmd)
})
