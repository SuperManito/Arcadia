interface WallParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

const partsFormatter = new Map<string, Intl.DateTimeFormat>()

function getFormatter(tz: string): Intl.DateTimeFormat {
  let f = partsFormatter.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
    partsFormatter.set(tz, f)
  }
  return f
}

export function zonedParts(ts: number, tz: string): WallParts {
  const parts = getFormatter(tz).formatToParts(new Date(ts))
  const pick = (type: string) => Number(parts.find(p => p.type === type)?.value ?? 0)
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    hour: pick('hour'),
    minute: pick('minute'),
  }
}

/**
 * 某瞬间在目标时区的 UTC 偏移毫秒数
 */
function zoneOffsetMs(ts: number, tz: string): number {
  const p = zonedParts(ts, tz)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ts / 60_000) * 60_000
}

/**
 * 目标时区本地日零点（含时/分）对应的 UTC 瞬间；二次取偏移修正 DST 边界
 */
export function localDayStart(date: Date, tz: string): Date {
  const p = zonedParts(date.getTime(), tz)
  const guess = Date.UTC(p.year, p.month - 1, p.day)
  const offsetAtGuess = zoneOffsetMs(guess, tz)
  const offsetAtMidnight = zoneOffsetMs(guess - offsetAtGuess, tz)
  return new Date(guess - offsetAtMidnight)
}

/**
 * 目标时区本周周一零点对应的 UTC 瞬间（ISO 周，周一起算）
 */
export function localWeekStart(date: Date, tz: string): Date {
  const dayStart = localDayStart(date, tz)
  const p = zonedParts(dayStart.getTime(), tz)
  const weekday = (new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7
  return localDayStart(new Date(dayStart.getTime() - weekday * 86_400_000), tz)
}

export function formatZonedTime(date: Date, tz: string): string {
  const p = zonedParts(date.getTime(), tz)
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

export function formatZonedDay(date: Date, tz: string): string {
  const p = zonedParts(date.getTime(), tz)
  return `${p.month}/${p.day}`
}
