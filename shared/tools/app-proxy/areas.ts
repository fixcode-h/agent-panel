/** 按节点名认地区：机场都把地区写在名字里，没有别的字段可用 */
import { t } from '../../i18n.ts'

interface Area {
  id: string
  label: () => string
  /** 两个字母的代码要求前后不是字母，免得把别的词认进来 */
  re: RegExp
}

// 模块状态：常量，加载后不改。顺序就是页面上的顺序
export const AREAS: Area[] = [
  { id: 'hk', label: () => t('香港'), re: /香港|港|hong\s?kong|(?<![a-z])hkg?(?![a-z])|🇭🇰/i },
  { id: 'tw', label: () => t('台湾'), re: /台湾|台灣|台北|taiwan|(?<![a-z])twn?(?![a-z])|🇹🇼/i },
  { id: 'jp', label: () => t('日本'), re: /日本|东京|東京|大阪|japan|tokyo|osaka|(?<![a-z])jpn?(?![a-z])|🇯🇵/i },
  { id: 'sg', label: () => t('新加坡'), re: /新加坡|狮城|singapore|(?<![a-z])sgp?(?![a-z])|🇸🇬/i },
  { id: 'kr', label: () => t('韩国'), re: /韩国|韓國|首尔|korea|seoul|(?<![a-z])krn?(?![a-z])|🇰🇷/i },
  {
    id: 'us',
    label: () => t('美国'),
    re: /美国|美國|洛杉矶|圣何塞|硅谷|西雅图|纽约|united\s?states|america|los\s?angeles|(?<![a-z])usa?(?![a-z])|🇺🇸/i,
  },
]
export const OTHER_AREA = 'other'

export const areaOf = (name: string) => AREAS.find((a) => a.re.test(name))?.id ?? OTHER_AREA
export const areaLabel = (id: string) => AREAS.find((a) => a.id === id)?.label() ?? t('其他')

/** 机场塞在节点列表里的公告（剩余流量、到期时间、官网）：不是节点，选上就连不通 */
export const isNotice = (name: string) =>
  /剩余流量|流量重置|重置剩余|距离下次|套餐到期|到期时间|过期时间|有效期|官网|官方网|最新网址|备用网址|订阅地址|更新订阅|请更新|客服|交流群|电报群|qq群|tg群|traffic\s*[:：]|expire\s*[:：]/i.test(
    name,
  )
