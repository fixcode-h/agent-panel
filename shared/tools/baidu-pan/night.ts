/** 「夜里下」的时段：HH:MM 到 HH:MM，可以跨零点（23:00–07:00）。只判断能不能开新任务，已经在下的不会被掐断 */

const minutes = (hm: string) => {
  const [h, m] = hm.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

export interface NightWindow {
  from: string
  to: string
}

/** 现在在不在时段里；起止一样表示全天 */
export function inNight(now: Date, w: NightWindow) {
  const n = now.getHours() * 60 + now.getMinutes()
  const a = minutes(w.from)
  const b = minutes(w.to)
  if (a === b) return true
  return a < b ? n >= a && n < b : n >= a || n < b
}

/** 离下一次时段开始还有多少毫秒；已经在时段里是 0 */
export function untilNight(now: Date, w: NightWindow) {
  if (inNight(now, w)) return 0
  const start = new Date(now)
  start.setHours(Math.floor(minutes(w.from) / 60), minutes(w.from) % 60, 0, 0)
  if (start <= now) start.setDate(start.getDate() + 1)
  return start.getTime() - now.getTime()
}
