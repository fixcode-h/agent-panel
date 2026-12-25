import { t } from '@shared/i18n'
import type { ProjectLesson } from '@shared/schema'

/** 这条教训什么时候提醒：改哪些文件、跑哪些命令前；都没写才是「所有改动」（以前只写了命令的也显示成「所有改动」） */
export function lessonScope(l: Pick<ProjectLesson, 'paths' | 'triggers'>): string {
  const { commands } = l.triggers
  return (
    [...l.paths, commands.length ? t('跑 {list} 前', { list: commands.join('、') }) : ''].filter(Boolean).join('  ') ||
    t('所有改动')
  )
}
