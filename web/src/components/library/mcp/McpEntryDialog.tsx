import { useState, type ReactNode } from 'react'
import { CircleAlert, CircleCheck, Loader2, Wand2, Zap } from 'lucide-react'
import type { McpEntry, McpOverview, McpServer, McpTestResult } from '@shared/library'
import type { McpDraft } from '@shared/mcp-json'
import { t } from '@shared/i18n'
import { hasMask } from '@shared/setting-fields/secrets'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input, Textarea } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { Segmented } from '@/components/ui/segmented'
import { McpJsonFill } from '@/components/library/McpJsonFill'
import { formOf, formOk, nameOk, serverOf, type McpForm } from './mcp-form'

/** 点「用 AI 排查修复」时带去的东西；fill 把修好的配置填回表单（名字不动） */
export interface McpDiagnose {
  server: McpServer
  error: string
  clis: string[]
  fill: (d: Omit<McpDraft, 'name'>) => void
}

/**
 * 添加、编辑一个 MCP 工具的弹窗：图标栏「MCP 工具」页和项目「技能与 MCP」页共用。
 * 两边存的是同一个库，重名判断、字段、测试都只在这里写一份；各自传自己不一样的：
 * 存到哪个接口、勾选 Agent 那一行的标题、多出来的选项（scope）、AI 排查怎么走
 */
export function McpEntryDialog({
  entry,
  data,
  clisLabel,
  scope,
  test: runTest,
  save,
  onDiagnose,
  onClose,
  children,
}: {
  /** 不给是新建 */
  entry?: McpEntry
  data: Pick<McpOverview, 'clis' | 'servers'>
  clisLabel: string
  scope?: (clis: string[]) => ReactNode
  test: (server: McpServer) => Promise<McpTestResult>
  save: (server: McpServer, clis: string[]) => Promise<void>
  onDiagnose: (d: McpDiagnose) => void
  onClose: () => void
  /** 叠在这个弹窗上面的弹窗（AI 排查） */
  children?: ReactNode
}) {
  const [name, setName] = useState(entry?.name ?? '')
  const [form, setForm] = useState(() => formOf(entry))
  const [clis, setClis] = useState<string[]>(entry?.clis ?? data.clis.map((c) => c.id))
  const [busy, setBusy] = useState(false)
  const [test, setTest] = useState<McpTestResult | 'running' | null>(null)
  const set = (p: Partial<McpForm>) => setForm((f) => ({ ...f, ...p }))

  const fill = (d: Omit<McpDraft, 'name'>) => {
    setForm(formOf(d))
    setTest(null)
  }
  // 粘贴 JSON 分析出来的配置：编辑已有工具时名字不能改，只换其余各项
  const fillFrom = (d: McpDraft) => {
    if (!entry && d.name) setName(d.name)
    fill(d)
  }
  const valid = formOk(name, form)
  // 名字已经有了（包括只在 Agent 自己配置里的）：存下去会把那条连同它的令牌一起盖掉。服务端也会再拦一次
  const taken = !entry && data.servers.some((s) => s.name === name)

  const doTest = async () => {
    setTest('running')
    try {
      setTest(await runTest(serverOf(name, form)))
    } catch (e) {
      setTest({ ok: false, error: (e as Error).message, tools: [] })
    }
  }
  const doSave = async () => {
    setBusy(true)
    try {
      await save(serverOf(name, form), clis)
    } catch (e) {
      toast.error((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={entry ? t('编辑 MCP 工具') : t('添加 MCP 工具')}
      footer={
        <>
          <Button variant="secondary" onClick={doTest} disabled={!valid || test === 'running'}>
            {test === 'running' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
            {t('测试连接')}
          </Button>
          <span className="flex-1 text-footnote text-warning">{taken ? t('已经有同名的工具了') : ''}</span>
          <Button variant="secondary" onClick={onClose}>
            {t('取消')}
          </Button>
          <Button onClick={doSave} disabled={!valid || taken || busy}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('保存')}
          </Button>
        </>
      }
    >
      <McpJsonFill onFill={fillFrom} />
      <label className="flex flex-col gap-1.5">
        <span className="text-body font-medium">{t('名字')}</span>
        <Input
          value={name}
          disabled={!!entry}
          onChange={(e) => setName(e.target.value.trim())}
          placeholder="github"
          className="font-mono"
        />
        <span className="text-footnote text-subtle">
          {name && !nameOk(name) ? t('工具名只能用字母、数字、- 和 _') : t('创建后不能改名')}
        </span>
      </label>
      <Segmented
        label={t('连接方式')}
        value={form.transport}
        onChange={(transport) => {
          set({ transport })
          setTest(null)
        }}
        options={[
          { id: 'stdio', label: t('本地命令') },
          { id: 'http', label: t('远程地址') },
        ]}
      />
      {form.transport === 'stdio' ? (
        <>
          <Field
            label={t('启动命令')}
            value={form.command}
            placeholder="npx"
            onChange={(command) => set({ command })}
          />
          <Field
            label={t('参数')}
            value={form.args}
            placeholder="-y @modelcontextprotocol/server-filesystem ~/projects"
            hint={t('用空格分开，含空格的参数加引号')}
            secret
            onChange={(args) => set({ args })}
          />
          <Field
            lines
            label={t('环境变量')}
            value={form.env}
            placeholder="API_KEY=..."
            hint={t('一行一个，写成 名字=值')}
            secret
            onChange={(env) => set({ env })}
          />
        </>
      ) : (
        <>
          <Field
            label={t('地址')}
            value={form.url}
            placeholder="https://example.com/mcp"
            secret
            onChange={(url) => set({ url })}
          />
          <Field
            lines
            label={t('请求头')}
            value={form.headers}
            placeholder="Authorization: Bearer ..."
            hint={t('一行一个，写成 名字: 值')}
            secret
            onChange={(headers) => set({ headers })}
          />
        </>
      )}
      {scope?.(clis)}
      <div className="flex flex-col gap-2">
        <span className="text-body font-medium">{clisLabel}</span>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {data.clis.map((c) => (
            <Checkbox
              key={c.id}
              checked={clis.includes(c.id)}
              onChange={(v) => setClis((p) => (v ? [...p, c.id] : p.filter((x) => x !== c.id)))}
              label={c.name}
            />
          ))}
        </div>
      </div>
      {children}
      {test && test !== 'running' && (
        <TestResult
          result={test}
          onDiagnose={() => onDiagnose({ server: serverOf(name, form), error: test.error ?? '', clis, fill })}
        />
      )}
    </Modal>
  )
}

/** 一格：名字、等宽字体的输入框（lines 是多行）、下面一句怎么填；secret 是可能写着令牌的，有遮过的时候多说一句 */
function Field({
  label,
  value,
  placeholder,
  hint,
  lines,
  secret,
  onChange,
}: {
  label: string
  value: string
  placeholder: string
  hint?: string
  lines?: boolean
  secret?: boolean
  onChange: (v: string) => void
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-body font-medium">{label}</span>
      {lines ? (
        <Textarea
          rows={3}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          spellCheck={false}
          className="font-mono text-footnote"
        />
      ) : (
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="font-mono"
        />
      )}
      {hint && <span className="text-footnote text-subtle">{hint}</span>}
      {secret && hasMask(value) && (
        <span className="text-footnote text-subtle">
          {t('存好的令牌只显示末四位（••••1234）：不动它就还是原来的值，要换就把圆点和末四位整段换成新的。')}
        </span>
      )}
    </label>
  )
}

/** 「测试连接」的结果：连上了列出有哪些工具，连不上写原因并给「用 AI 排查修复」 */
function TestResult({ result, onDiagnose }: { result: McpTestResult; onDiagnose: () => void }) {
  return (
    <div className={`rounded-lg px-3 py-2.5 text-footnote ${result.ok ? 'bg-success/8' : 'bg-warning/8'}`}>
      <p className="flex items-center gap-1.5 font-medium">
        {result.ok ? (
          <CircleCheck className="h-4 w-4 text-success" />
        ) : (
          <CircleAlert className="h-4 w-4 text-warning" />
        )}
        {result.ok
          ? t('连接成功，{n} 个工具', { n: result.tools.length })
          : t('连接失败：{error}', { error: result.error ?? '' })}
      </p>
      {!result.ok && (
        <Button size="sm" variant="secondary" className="mt-2" onClick={onDiagnose}>
          <Wand2 className="h-3.5 w-3.5 text-accent-text" />
          {t('用 AI 排查修复')}
        </Button>
      )}
      {!!result.tools.length && (
        <ul className="mt-2 flex max-h-40 flex-col gap-1 overflow-y-auto">
          {result.tools.map((x) => (
            <li key={x.name} className="flex gap-2">
              <span className="shrink-0 font-mono">{x.name}</span>
              <span className="line-clamp-1 text-muted">{x.description}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
