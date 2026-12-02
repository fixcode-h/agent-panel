import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { DirBranches } from '@shared/schema'
import { api } from '@/lib/api'
import { Select } from '@/components/ui/input'
import { RowList } from '@/components/ui/row-list'
import { DirPicker, useDirInfo } from './DirPicker'

/**
 * 项目设置里的 cherry-pick 目标（用户要求，2026-12-02 起可以设多个）：Git 项目每行从本地分支里下拉选，
 * P4 项目每行填目标工作区里的项目路径（可以浏览选目录），其他情况说明不能设。
 * Agent 被要求 cherry-pick 时按这里的目标做：用户点了哪几个搬哪几个，没点就按顺序搬到全部（见 server/cherry-pick.ts 的 cherryPickFor）。
 * 编辑时允许有空行（刚点「添加」还没填），保存时由调用方去掉空行
 */
export function CherryPickTarget({
  vcs,
  path,
  value,
  onChange,
}: {
  vcs: 'git' | 'p4' | 'svn' | 'none'
  path: string
  value: string[]
  onChange: (v: string[]) => void
}) {
  const [branches, setBranches] = useState<DirBranches | null>(null)
  useEffect(() => {
    if (vcs !== 'git' || !path) return setBranches(null)
    let alive = true
    api
      .dirBranches(path)
      .then((r) => alive && setBranches(r))
      .catch(() => alive && setBranches({ current: null, branches: [] }))
    return () => {
      alive = false
    }
  }, [vcs, path])
  if (vcs === 'p4')
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted">{t('目标项目路径')}</span>
        <RowList
          items={value}
          onChange={onChange}
          newItem={() => ''}
          addLabel={t('添加目标路径')}
          renderRow={({ item, index, set, remove }) => (
            <P4TargetRow value={item} index={index} onChange={set} remove={remove} />
          )}
        />
        <span className="text-xs text-subtle">
          {t(
            'P4 项目：填要 cherry-pick 过去的分支在本机的项目目录（目标工作区里的同一个项目），可以加多个。让 Agent 搬时说搬到哪几个，没说就按顺序搬到全部。',
          )}
        </span>
      </div>
    )
  if (vcs !== 'git')
    return (
      <p className="text-xs text-subtle">
        {path ? t('项目目录不是 Git 仓库或 P4 工作区，不能设置。') : t('先选好本地目录。')}
      </p>
    )
  // 已经存下的分支本地没有了（被删、换了机器）也列出来，免得打开设置就被悄悄清掉
  const list = (branches?.branches ?? []).filter((b) => b !== branches?.current)
  const free = list.filter((b) => !value.includes(b))
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted">{t('目标分支')}</span>
      <RowList
        items={value}
        onChange={onChange}
        // 新一行先占上还没选的第一个分支，省一次下拉
        newItem={() => free[0] ?? ''}
        canAdd={!branches || free.length > 0}
        addLabel={t('添加目标分支')}
        renderRow={({ item, index, set, remove }) => {
          // 每行只列别的行没选的分支，同一个分支不会选两次
          const others = value.filter((v, i) => i !== index)
          const options = [
            ...(item ? [] : [{ value: '', label: t('选择分支') }]),
            ...(item && !list.includes(item)
              ? [{ value: item, label: t('{name}（本地没有这个分支）', { name: item }) }]
              : []),
            ...list.filter((b) => !others.includes(b)).map((b) => ({ value: b, label: b })),
          ]
          return (
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Select
                  aria-label={t('目标分支 {n}', { n: index + 1 })}
                  value={item}
                  onChange={(e) => set(e.target.value)}
                  options={options}
                />
              </div>
              {remove}
            </div>
          )
        }}
      />
      <span className="text-xs text-subtle">
        {t(
          'Git 项目：让 Agent cherry-pick 时提交到这些本地分支（当前所在的分支不列出），可以加多个。让 Agent 搬时说搬到哪几个，没说就按顺序搬到全部。',
        )}
      </span>
    </div>
  )
}

/** P4 的一行：目录检查结果按这一行的路径各查各的 */
function P4TargetRow({
  value,
  index,
  onChange,
  remove,
}: {
  value: string
  index: number
  onChange: (v: string) => void
  remove: React.ReactNode
}) {
  const info = useDirInfo(value)
  return (
    <DirPicker
      label={t('目标项目路径 {n}', { n: index + 1 })}
      showLabel={false}
      value={value}
      onChange={onChange}
      info={info}
      hint={t('填目标工作区里的项目目录，或者点「浏览」选。')}
      action={remove}
    />
  )
}
