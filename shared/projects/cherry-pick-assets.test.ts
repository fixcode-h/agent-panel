import assert from 'node:assert/strict'
import test from 'node:test'
import { assetExtsOf, compiledSources, isAssetPath, parseAssetExts } from './cherry-pick-assets.ts'

test('cherry-pick 资源文件清单：几种写法都认，没设时用默认，设成空只看二进制', () => {
  assert.deepEqual(parseAssetExts('uasset, *.PNG，.umap  .uasset\n带/路径'), ['.uasset', '.png', '.umap'])
  assert.ok(assetExtsOf(undefined).includes('.uasset'))
  assert.ok(assetExtsOf({}).includes('.umap'))
  assert.deepEqual(assetExtsOf({ cherryPickAssets: [] }), [])
  assert.equal(isAssetPath('Content/UI/Hero.UASSET', ['.uasset']), true)
  assert.equal(isAssetPath('Source/Hero.cpp', ['.uasset']), false)
  assert.equal(isAssetPath('.png', ['.png']), false, '只有扩展名、没有文件名的不算')
})

test('编译产物找源文件：按文件名认，同名的取目录对得上最多的；不是产物、没有源文件的不给', () => {
  const files = ['Script/UI/Home.lua', 'Script/Game/Home.lua', 'Script/Main.lua']
  assert.deepEqual(compiledSources('ScriptBytecode/PC/UI/Home.luac', files), ['Script/UI/Home.lua'])
  assert.deepEqual(compiledSources('ScriptBytecode\\PC\\HOME.luac', files), files.slice(0, 2))
  assert.deepEqual(compiledSources('ScriptBytecode/Other.luac', files), [])
  assert.deepEqual(compiledSources('Script/Main.lua', files), [])
  assert.ok(isAssetPath('a.luac', assetExtsOf(undefined)))
})
