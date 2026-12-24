/** 英文词典的一部分，键是中文原文：花费怎么算、花费账本、全局上限、用量页的金额（shared/spend、server/usage、web/src/components/usage） */
export const EN_SPEND: Record<string, string> = {
  // 用量页顶上一条和「全局上限」一组
  今天走供应商花了: 'Spent via providers today',
  这个月走供应商花了: 'Spent via providers this month',
  '只算走供应商（按量付费）的：对话、流程节点、起标题这类小活都算，删掉的对话也算。用账号登录跑的是订阅，不算也不拦。账从升级到这个版本那天开始记。':
    'Only counts pay-as-you-go providers: conversations, workflow steps, and small jobs such as naming conversations, including deleted conversations. Runs on a signed-in account use your subscription, so they are neither counted nor stopped. Records start from the day you upgraded to this version.',
  '全局上限 {cap}': 'Global cap {cap}',
  '没设全局上限，可以在下面设': 'No global cap; you can set one below',
  全局上限用掉的比例: 'Share of the global cap used',
  '到上限了，走供应商的都停下了，用账号的照跑。要接着跑，在下面「全局上限」里调高。':
    'Cap reached: everything running on a provider has stopped; runs on accounts continue. To keep going, raise it under “Global cap” below.',
  '另有 {n} token 没有单价，没算进去，也拦不住。在「设置 → 模型」里给它们填单价。':
    'Another {n} tokens have no price, so they are not counted and cannot be capped. Set their prices under Settings → Model.',
  '{label}要填 {min} 到 {max} 之间的数': '{label} must be a number between {min} and {max}',
  全局上限: 'Global cap',
  上限金额: 'Cap amount',
  '走供应商花到这么多就停下，用账号的照跑': 'Provider runs stop at this amount; account runs continue',
  '用到 80% 提醒一次；到了上限，正在走供应商的对话、子任务和工作流都停下，之后再发消息也不跑，调高上限或到下一期才能接着做。没有单价的模型算不出钱，拦不住。留空是不限。':
    'Warns once at 80%. When the cap is reached, conversations, subtasks, and workflows running on a provider stop, and new messages do not run until you raise the cap or the next period starts. Models without a price cannot be capped. Leave empty for no limit.',
  多久清零: 'Resets',
  '按本机时间，到下一期从 0 重新算': 'In local time; starts from 0 in each new period',
  每月: 'Monthly',
  币种: 'Currency',
  '上限和这一页的金额都用它；每一笔仍按原来的币种记':
    'Used for the cap and every amount on this page; each charge is still recorded in its own currency',
  人民币: 'CNY',
  汇率: 'Exchange rate',
  '按 1 美元 = {rate} 元折算，固定值，不联网取': 'Converts at 1 USD = {rate} CNY; a fixed value, never fetched online',
  '1 美元 =': '1 USD =',
  // 金额怎么来的
  '没有单价，算不出来': 'No price, cost unknown',
  '（按 1 美元 = {rate} 元折算）': ' (at 1 USD = {rate} CNY)',
  '{cost} 按官方价估，经中转、有折扣的和实际账单会不一样':
    '{cost} is estimated at official prices; the bill from a relay or a discounted plan will differ',
  '含估算：{cost} 是没记模型的老记录，按 {model} 的官方价估':
    'Includes an estimate: {cost} comes from older records without a model, priced at official {model} rates',
  '另有 {n} token 没有单价，没算进去': 'Another {n} tokens have no price and are not included',
  '每次请求当时就算好记下来，换了供应商也不会重算。单价先用你在「设置 → 模型」里填的，再用 Agent 自己报的（只信 Claude 模型和账号登录），再用面板带的官方价（DeepSeek 分高峰、空闲）；都没有的算不出来，单独列出 token。用账号登录跑的是订阅，金额是折算的，不是真的扣钱。':
    'Each request is priced and recorded when it happens, so switching providers never recalculates it. The price comes from what you set under Settings → Model, then what the agent reports (trusted only for Claude models and signed-in accounts), then the official prices bundled with the panel (DeepSeek has peak and off-peak rates). Without any of these the cost is unknown and the tokens are listed separately. Runs on a signed-in account use your subscription, so their amounts are equivalents, not real charges.',
  '按单价折成美元，没有单价的模型没算进去': 'Converted to USD by price; models without a price are not included',
  // 分组和老记录
  '子任务和流程节点另外数次数；子任务的 token 算在派出它们的那一轮里。以前中途换过 CLI 的对话，各轮都按最后用的那个算。':
    'Subtasks and workflow steps are counted separately; subtask tokens belong to the turn that started them. In older conversations that switched CLI midway, every turn counts toward the last CLI used.',
  '起标题这类小活、流程节点、预热和压缩也算在里面，一次调用算一轮。':
    'Small jobs such as naming conversations, workflow steps, warm-ups, and compactions are included; each call counts as one turn.',
  '流程节点、预热和压缩': 'Workflow steps, warm-ups, and compactions',
  查模型信息: 'Model info lookup',
  面板直接调用: 'Direct panel calls',
  老记录: 'Older records',
  老记录按哪个模型估: 'Model for older records',
  '升级前的记录没记是哪个模型，按这个模型的官方价估':
    'Records from before the upgrade have no model, so they are estimated at this model’s official price',
  '{model} 官方单价（每百万 token，{date}）：输入 {input}、输出 {output}、缓存命中 {hit}、缓存写入 {write}。官方分高峰、空闲两档，空闲价是高峰价的一半；北京时间周一至周五 9:00-12:00、14:00-18:00 为高峰，其余时段（含周末、法定节假日）为空闲。每一轮按它开始的时间归档。缓存写入官方没有单列，按未命中输入价计。':
    'Official {model} prices (per million tokens, {date}): input {input}, output {output}, cache hit {hit}, cache write {write}. The vendor has peak and off-peak tiers, with off-peak at half the peak price: peak is 9:00-12:00 and 14:00-18:00 Beijing time on weekdays, everything else (weekends and public holidays included) is off-peak. Each turn is attributed by the time it started. Cache writes are not priced separately by the vendor, so they are billed at the cache-miss input price.',
  // 模型的单价（web/src/components/settings/ModelPrice.tsx）
  '单价（每百万 token）': 'Price (per million tokens)',
  单价的币种: 'Price currency',
  '不填按面板带的官方价算（{date} 抓取）；经中转、有折扣的在这里填实际的单价。':
    'If empty, the bundled official price is used (captured {date}). For a relay or a discounted plan, enter the actual price here.',
  '填了就按它算。不填的话，Claude 模型用 Claude Code 报的费用，别的算不出来，费用上限和全局上限也拦不住它。':
    'Used as is once set. If empty, Claude models use the cost Claude Code reports; for other models the cost is unknown, so neither the cost limit nor the global cap can stop them.',
  // 费用上限（项目设置）
  '按单价折成美元累计：先用你在「设置 → 模型」里填的单价，再用 Agent 自己报的（只信 Claude 模型和账号登录），再用面板带的官方价（DeepSeek 有）。都没有的算不出来，不计入。0 或留空表示不限。':
    'Adds up the cost in USD: first by the price you set under Settings → Model, then by what the agent reports (trusted only for Claude models and signed-in accounts), then by the official prices bundled with the panel (DeepSeek has them). Models with none of these are not counted. 0 or empty means no limit.',
  // 提醒和账本出错
  到全局花费上限了: 'Global spending cap reached',
  快到全局花费上限了: 'Close to the global spending cap',
  花费账本: 'spending records',
  '{file} 的内容坏了，又挪不开（可能被别的程序占用）':
    '{file} is damaged and cannot be moved aside (another program may be using it)',
  '{month} 的账坏了，原文件留在 {backup}，从 0 重新记；这个月的全局上限也从现在重新算':
    'The spending records for {month} are damaged. The original file is kept at {backup} and recording starts again from 0, so this month’s global cap also counts from now',
  '走供应商花的钱到了你设的全局上限，面板没有让这一轮开始。不是出错：用账号登录跑的不受影响。':
    'Spending via providers reached the global cap you set, so the panel did not start this turn. This is not an error, and runs on signed-in accounts are not affected.',
  '到「设置 → 用量统计」调高上限，再点「继续执行」；也可以在输入框里换成用账号的模型接着做。':
    'Raise the cap under Settings → Usage, then click “Continue”. You can also switch to a model that uses an account in the input box.',
  '花费账本读不出来，没法核对全局上限 {cap}，先不跑：{error}。重试一次，或在「设置 → 用量统计」里把上限清空':
    'The spending records cannot be read, so the global cap of {cap} cannot be checked and this will not run: {error}. Try again, or clear the cap under Settings → Usage',
}
