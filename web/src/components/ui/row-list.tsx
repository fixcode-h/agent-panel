import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { Button } from './button'
import { IconButton } from './icon-button'
import { Input } from './input'

/**
 * 可增删的一列行：每行由调用方画（输入框、下拉、目录选择……），删除按钮交给调用方放在行里合适的位置，
 * 列表下面一个「添加」按钮。和 ChipListInput 的区别：每一项要整行编辑（长路径、要浏览、要显示检查结果）时用这个。
 * key 用下标：行没有自己的 id，删中间一行时后面的行跟着上移，内容由 items 控制，不会串
 */
export function RowList<T>({
  items,
  onChange,
  newItem,
  renderRow,
  addLabel = t('添加'),
  max = 20,
  canAdd = true,
}: {
  items: T[]
  onChange: (items: T[]) => void
  /** 点「添加」时插入的新一行 */
  newItem: () => T
  renderRow: (row: { item: T; index: number; set: (v: T) => void; remove: React.ReactNode }) => React.ReactNode
  addLabel?: string
  max?: number
  /** 没东西可加时（例如分支都选完了）关掉添加按钮 */
  canAdd?: boolean
}) {
  return (
    <div className="flex flex-col gap-2">
      {items.map((item, index) => (
        <div key={index}>
          {renderRow({
            item,
            index,
            set: (v) => onChange(items.map((x, i) => (i === index ? v : x))),
            remove: (
              <IconButton
                icon={X}
                size="sm"
                label={t('删除这一项')}
                onClick={() => onChange(items.filter((_, i) => i !== index))}
              />
            ),
          })}
        </div>
      ))}
      <div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!canAdd || items.length >= max}
          onClick={() => onChange([...items, newItem()])}
        >
          <Plus className="h-3.5 w-3.5" />
          {addLabel}
        </Button>
      </div>
    </div>
  )
}

/** 设置 → 组件里的样例 */
export function RowListSpecimen() {
  const [rows, setRows] = useState(['D:/p4/main', 'D:/p4/release'])
  return (
    <div className="w-full max-w-[520px]">
      <RowList
        items={rows}
        onChange={setRows}
        newItem={() => ''}
        addLabel={t('添加目标')}
        renderRow={({ item, set, remove }) => (
          <div className="flex items-center gap-2">
            <Input value={item} onChange={(e) => set(e.target.value)} className="font-mono" aria-label={t('路径')} />
            {remove}
          </div>
        )}
      />
    </div>
  )
}
