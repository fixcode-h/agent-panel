/**
 * 模型目录的接口契约（写法见 ./define.ts）。
 *
 * - info：整份目录（内置的加上用户补充的）。setPrice：给一个模型填单价（每百万 token，币种一起填），null 清掉。
 * - lookup / lookupJob / stopLookup：AI 补全单个模型的上下文、最大输出这些，马上返回编号再查进度。
 *
 * - discover：用户点「联网检查」时起一次查询，马上返回编号；Agent 查完把目录里没有的模型列成候选，不自动写入。
 * - discoverJob / stopDiscover：查进度、停掉。
 * - addEntries：用户勾选的候选写进补充目录（config/models.json），同厂商同 id 的覆盖。
 * - removeEntry：删掉一条补充记录；同名的内置记录重新生效。
 */
import { z } from 'zod'
import { endpoint, shaped } from './define.ts'
import { API_PROTOCOLS } from '../accounts.ts'
import { ModelCatalogEntry } from '../models/catalog.ts'
import type { ModelCatalogInfo, ModelLookupJob } from '../models/catalog.ts'
import { ModelDiscoverJob } from '../models/discover.ts'

const Entries = z.object({ entries: z.array(ModelCatalogEntry) })

const Lookup = shaped<ModelLookupJob>(
  z.looseObject({ id: z.string(), model: z.string(), status: z.enum(['running', 'done', 'failed']), text: z.string() }),
)

export const modelCatalogContract = {
  info: endpoint({
    method: 'GET',
    path: '/model-catalog',
    res: shaped<ModelCatalogInfo>(
      z.looseObject({ entries: z.array(z.looseObject({})), file: z.string(), userKeys: z.array(z.string()) }),
    ),
  }),
  setPrice: endpoint({
    method: 'PUT',
    path: '/model-catalog/price',
    body: z.object({ vendor: z.string(), id: z.string(), price: ModelCatalogEntry.shape.price.nullable() }),
    res: Entries,
  }),
  lookup: endpoint({
    method: 'POST',
    path: '/model-catalog/lookup',
    body: z.object({ model: z.string(), protocol: z.enum(API_PROTOCOLS).optional(), cli: z.string().optional() }),
    res: Lookup,
  }),
  lookupJob: endpoint({ method: 'GET', path: '/model-catalog/lookup/:id', res: Lookup }),
  stopLookup: endpoint({ method: 'POST', path: '/model-catalog/lookup/:id/stop', body: z.object({}), res: Lookup }),
  discover: endpoint({ method: 'POST', path: '/model-catalog/discover', body: z.object({}), res: ModelDiscoverJob }),
  discoverJob: endpoint({ method: 'GET', path: '/model-catalog/discover/:id', res: ModelDiscoverJob }),
  stopDiscover: endpoint({
    method: 'POST',
    path: '/model-catalog/discover/:id/stop',
    body: z.object({}),
    res: ModelDiscoverJob,
  }),
  addEntries: endpoint({
    method: 'POST',
    path: '/model-catalog/entries',
    body: z.object({ entries: z.array(ModelCatalogEntry).min(1).max(100) }),
    res: Entries,
  }),
  removeEntry: endpoint({
    method: 'POST',
    path: '/model-catalog/entries/remove',
    body: z.object({ vendor: z.string().min(1), id: z.string().min(1) }),
    res: Entries,
  }),
}
