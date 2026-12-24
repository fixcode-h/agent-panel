/**
 * 没认出面板项目时，要项目的工具怎么办（ADR 0114）：下面有好几个、或 project 参数对不上的，照样列出来，
 * 调用时说清楚能选哪几个；根本不在哪个项目里的不列，免得在不相干的目录里白占清单
 */
import { projectAt } from '../projects.ts'
import type { ExtSourceCtx } from './source.ts'

/** 返回调用时要回的原因；空串是不在任何项目里 */
export async function whichProject(c: ExtSourceCtx): Promise<string> {
  const { many } = await projectAt(c.session.cwd, c.want)
  if (!many?.length) return ''
  // 重名的光写名字还是分不清：带上 id
  const same = (name: string) => many.filter((p) => p.name === name).length > 1
  const names = many.map((p) => (same(p.name) ? `${p.name}（id ${p.id}）` : p.name)).join('、')
  return c.want
    ? `没有叫「${c.want}」的面板项目。能选的：${names}。调用时带 project=项目名或 id。`
    : `这个目录对得上 ${many.length} 个面板项目：${names}。调用时带 project=项目名或 id。`
}
