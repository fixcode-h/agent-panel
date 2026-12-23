import type { UndoRest } from '@shared/api-contract/task-actions'
import { t } from '@shared/i18n'
import { toast } from '@/lib/toast'

/** 列前几个文件名，多的省略 */
export const headFiles = (files: string[]) => {
  const head = files.slice(0, 3).join('、')
  return files.length > 3 ? `${head}…` : head
}

/**
 * 撤销成功之后的提示（改动卡片、更改里的单个文件、撤回到某条消息都用这一个）：没有留底没动的文件、
 * P4 那边没跟上的原因、还要先 resolve 的也要说，不能只报一句「已撤销」让用户以为都撤了
 */
export function undoToast(done: string, r: UndoRest) {
  if (done) toast.success(done)
  if (r.left?.length)
    toast.warning(
      t('有 {n} 个文件没有留底，没有动：{files}。要撤销请在编辑器或版本管理里手动处理。', {
        n: r.left.length,
        files: headFiles(r.left),
      }),
    )
  if (r.note)
    toast.warning(
      t('文件已经写回去了，但 P4 那边没跟上：{reason}。恢复后请在 P4 里看一眼这几个文件的签出状态。', {
        reason: r.note,
      }),
    )
  if (r.resolve?.length)
    toast.warning(
      t(
        '{files} 已经撤销，但你同步过别人提交的新版本、还没有 resolve：签出留着，提交前先在 P4V 里 Resolve（用对方的版本或合并）。',
        {
          files: headFiles(r.resolve),
        },
      ),
    )
}
