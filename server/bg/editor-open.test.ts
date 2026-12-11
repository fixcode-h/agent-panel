import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildsEditorTarget, editorOpenNote } from './editor-open.ts'

const BUILD =
  'Engine\\Build\\BatchFiles\\Build.bat GameEditor Win64 Development -Project="D:\\P\\Game.uproject" -WaitMutex'
const procs =
  (...cmds: string[]) =>
  async () =>
    new Map(cmds.map((c, i) => [i + 1, c]))

test('编译编辑器目标时编辑器开着先提醒', async () => {
  assert.equal(buildsEditorTarget(BUILD), true)
  assert.equal(buildsEditorTarget('Build.bat Game Win64 Development'), false)
  assert.equal(buildsEditorTarget('npm run build'), false)
  assert.match(await editorOpenNote([BUILD], procs('"D:\\UE\\UnrealEditor.exe" "D:\\P\\Game.uproject"')), /LNK1104/)
  // 没开、只有 -Cmd、别的项目的编辑器、不是编辑器目标：都不提醒
  assert.equal(await editorOpenNote([BUILD], procs('explorer.exe')), '')
  assert.equal(await editorOpenNote([BUILD], procs('"D:\\UE\\UnrealEditor-Cmd.exe" x.uproject')), '')
  assert.equal(await editorOpenNote([BUILD], procs('"D:\\UE\\UnrealEditor.exe" "D:\\Q\\Other.uproject"')), '')
  assert.equal(await editorOpenNote(['Build.bat Game Win64 Development'], procs('UnrealEditor.exe')), '')
})
