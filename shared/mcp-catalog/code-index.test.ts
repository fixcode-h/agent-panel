import assert from 'node:assert/strict'
import test from 'node:test'
import { ideMcpLines, ideMcpPointer } from './code-index.ts'

test('JetBrains IDE 服务：参数规矩按缓存的参数表写，没有参数表时不点名参数；开了仅路由器时写明 execute_tool 的 --参数名 值', () => {
  assert.deepEqual(ideMcpLines(undefined), [])
  // 还没问过服务：只写照工具自己的参数表传，不手写 projectPath（#398：Agent 照着给 lua_code 也传了）
  const plain = ideMcpLines([{ server: 'idea' }]).join('\n')
  assert.match(plain, /`idea` 是 JetBrains IDE/)
  assert.match(plain, /照这个工具自己的参数表传/)
  assert.doesNotMatch(plain, /projectPath|lua_code|execute_tool/)
  // 有参数表：点名有 projectPath 的和用 project 的
  const params = {
    search_in_files_by_text: [
      { name: 'searchText', type: 'string', required: true as const },
      { name: 'projectPath', type: 'string' },
    ],
    lua_code: [
      { name: 'action', type: 'search | files | outline | references', required: true as const },
      { name: 'query', type: 'string' },
      { name: 'project', type: 'string' },
    ],
  }
  const known = ideMcpLines([{ server: 'idea', params }]).join('\n')
  // projectPath 是 IDE 调任何工具前定项目用的：不再写「只有列了它的才传」（2026-11-23 lua_code 没带它，IDE 定不了项目）
  assert.match(
    known,
    /调任何工具（`search_in_files_by_text` 这类自带工具和插件工具都一样）之前要靠 `projectPath` 定项目/,
  )
  assert.doesNotMatch(known, /只有参数表里列了它的工具才传/)
  assert.match(known, /`lua_code` 另有 `project`/)
  assert.match(known, /Currently open projects/)
  // 面板挑出过 IDE 项目路径：直接写出来，规矩和常驻那一行都有
  const picked = ideMcpLines([{ server: 'idea', params, projectPath: 'G:/P4/Project' }]).join('\n')
  assert.match(picked, /调 `idea` 的工具都带 `projectPath`=`G:\/P4\/Project`/)
  assert.doesNotMatch(picked, /没把握就先不传/)
  assert.match(
    ideMcpPointer([{ server: 'idea', projectPath: 'G:/P4/Project' }]).join(''),
    /`projectPath`=`G:\/P4\/Project`/,
  )
  assert.doesNotMatch(ideMcpPointer([{ server: 'idea' }]).join(''), /projectPath/)
  // 参数表里谁都没有 projectPath：不提它
  assert.doesNotMatch(
    ideMcpLines([{ server: 'idea', params: { lua_code: params.lua_code } }]).join('\n'),
    /projectPath/,
  )
  // 仅路由器：例子从参数表里挑（lua_code 的 action 第一个取值）
  const router = ideMcpLines([{ server: 'idea', router: true, params }]).join('\n')
  assert.match(router, /`lua_code --action search`/)
  assert.match(router, /不要写成 `参数名=值`/)
  assert.doesNotMatch(ideMcpLines([{ server: 'idea', router: true }]).join('\n'), /例如/)
})
