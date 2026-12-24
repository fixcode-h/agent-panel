/** 英文词典的一部分，键是中文原文：一次性小活直接调供应商接口时的报错（server/oneshot） */
export const EN_ONESHOT: Record<string, string> = {
  优化说明文件: 'Improving instruction files',
  'UI 设计小活': 'UI design helper tasks',
  '{provider}：{error}': '{provider}: {error}',
  回答被供应商的内容审核拦下了: "The provider's content filter blocked the reply",
  '写到输出上限还没写完，可以换一个模型，或在「模型」里把最大输出调大':
    'The reply hit the output limit before it was finished. Try another model, or raise the max output in Settings → Model',
  '想得太久，到输出上限了还没写到正文，可以换一个模型，或在「模型」里把最大输出调大':
    'The model spent the whole output limit thinking and never got to the answer. Try another model, or raise the max output in Settings → Model',
  接口没有说完就断开了: 'The API closed the connection before the reply was finished',
  接口没有返回正文: 'The API returned no text',
  '接口说到一半断开了：{error}': 'The API connection dropped mid-reply: {error}',
  '接口报错：{error}': 'The API reported an error: {error}',
}
