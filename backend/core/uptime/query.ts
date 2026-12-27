import type { uptimeMonitorModel } from '../../db'
import type { UptimeBar, UptimeRange, UptimeSegment, UptimeStatus } from '../type/uptime'
import db, { Prisma } from '../../db'
import { dateToString } from '../../utils'
import { parseTaskAlertChannelIds } from '../cron/alertChannel'
import { getCronTimezone } from '../cron/engine'
import { UPTIME_STATUS_BAR_CHECK_LIMIT } from '../type/uptime'
import { formatZonedDay, formatZonedTime, localDayStart } from './tz'

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

interface MonitorDerived {
  current_status: UptimeStatus | 'paused'
  last_check_time: Date | null
  last_latency: number | null
}

async function deriveMonitors(monitors: uptimeMonitorModel[]): Promise<Map<number, MonitorDerived>> {
  const result = new Map<number, MonitorDerived>()
  if (monitors.length === 0)
    return result
  const ids = monitors.map(m => m.id)
  const openIncidents = await db.uptimeIncident.$list(
    {
      where: {
        monitor_id: { in: ids },
        end_time: null,
      },
    },
    {
      select: { monitor_id: true },
    },
  )
  const openSet = new Set(openIncidents.map(i => i.monitor_id))
  const lastRows = await db.$queryRaw<Array<{ monitor_id: number, check_time: string, ok: number, latency: number }>>`
    SELECT c.monitor_id AS monitor_id, c.check_time AS check_time, c.ok AS ok, c.latency AS latency
    FROM uptimeCheck c
    JOIN (
      SELECT monitor_id, MAX(check_time) AS mct
      FROM uptimeCheck
      WHERE monitor_id IN (${Prisma.join(ids)})
      GROUP BY monitor_id
    ) t ON c.monitor_id = t.monitor_id AND c.check_time = t.mct
    WHERE c.monitor_id IN (${Prisma.join(ids)})
    GROUP BY c.monitor_id
  `
  const lastMap = new Map(lastRows.map(r => [r.monitor_id, r]))
  const now = Date.now()
  for (const monitor of monitors) {
    const last = lastMap.get(monitor.id)
    const base = {
      last_check_time: last
        ? new Date(last.check_time)
        : null,
      last_latency: last ? last.latency : null,
    }
    if (monitor.enabled !== 1) {
      result.set(monitor.id, { current_status: 'paused', ...base })
      continue
    }
    const staleLimit = (2 * monitor.interval + 1) * MINUTE_MS
    if (!last || now - new Date(last.check_time).getTime() > staleLimit) {
      result.set(monitor.id, { current_status: 'nodata', ...base })
      continue
    }
    const status: UptimeStatus = openSet.has(monitor.id)
      ? 'down'
      : last.ok === 0
        ? 'degraded'
        : 'ok'
    result.set(monitor.id, { current_status: status, ...base })
  }
  return result
}

async function availabilityBatch(ids: number[], days: number): Promise<Map<number, number | null>> {
  const map = new Map<number, number | null>()
  if (ids.length === 0)
    return map
  for (const id of ids)
    map.set(id, null)
  const from = localDayStart(new Date(Date.now() - (days - 1) * DAY_MS), getCronTimezone())
  const rows = await db.uptimeDaily.$list(
    {
      where: {
        monitor_id: { in: ids },
        day: { gte: from },
      },
    },
    {
      select: { monitor_id: true, total: true, failed: true },
    },
  )
  const acc = new Map<number, { total: number, failed: number }>()
  for (const row of rows) {
    const cur = acc.get(row.monitor_id) ?? { total: 0, failed: 0 }
    cur.total += row.total
    cur.failed += row.failed
    acc.set(row.monitor_id, cur)
  }
  for (const [id, { total, failed }] of acc) {
    map.set(id, total > 0
      ? Math.round((total - failed) / total * 10000) / 100
      : null)
  }
  return map
}

function toMonitorRow(monitor: uptimeMonitorModel, derived: MonitorDerived | undefined, availability: number | null) {
  return {
    id: monitor.id,
    name: monitor.name,
    enabled: monitor.enabled,
    type: monitor.type,
    target: monitor.target,
    interval: monitor.interval,
    fail_threshold: monitor.fail_threshold,
    notify: monitor.notify,
    alert_channel_ids: parseTaskAlertChannelIds(monitor.alert_channels),
    remark: monitor.remark,
    last_check_time: derived?.last_check_time ?? null,
    current_status: derived?.current_status ?? 'nodata',
    last_latency: derived?.last_latency ?? null,
    availability_30d: availability,
  }
}

export interface UptimeListFilter {
  keyword?: string
  type?: string
  enabled?: number
  status?: string
  page: string
  size: string
}

/**
 * 列表页：current_status 是派生值，过滤必须先算 id 集合再进分页，否则条件被字段裁剪静默丢弃
 */
export async function getMonitorPage(filter: UptimeListFilter) {
  const base: Record<string, unknown> = {}
  const trimmed = filter.keyword?.trim()
  if (trimmed) {
    base.OR = [
      {
        name: { contains: trimmed },
      },
      {
        target: { contains: trimmed },
      },
    ]
  }
  if (filter.type)
    base.type = filter.type
  if (filter.enabled !== undefined)
    base.enabled = filter.enabled
  const orderBy = { id: 'asc' as const }

  if (filter.status) {
    const all = await db.uptimeMonitor.$list({ where: base, orderBy })
    const derived = await deriveMonitors(all)
    const matchedIds = all.filter(m => derived.get(m.id)?.current_status === filter.status).map(m => m.id)
    const page = Number(filter.page) || 1
    const size = Number(filter.size) || 20
    if (matchedIds.length === 0)
      return { data: [], total: 0, page, size }
    const byId = new Map(all.map(m => [m.id, m]))
    const rows = matchedIds.slice((page - 1) * size, page * size)
      .map(id => byId.get(id))
      .filter((m): m is uptimeMonitorModel => !!m)
    const availability = await availabilityBatch(rows.map(m => m.id), 30)
    return {
      data: rows.map(m => toMonitorRow(m, derived.get(m.id), availability.get(m.id) ?? null)),
      total: matchedIds.length,
      page,
      size,
    }
  }

  const page = await db.uptimeMonitor.$page({
    where: base,
    orderBy,
    page: filter.page,
    size: filter.size,
  })
  const derived = await deriveMonitors(page.data)
  const availability = await availabilityBatch(page.data.map(m => m.id), 30)
  return {
    ...page,
    data: page.data.map(m => toMonitorRow(m, derived.get(m.id), availability.get(m.id) ?? null)),
  }
}

export async function getMonitorDetail(id: number) {
  const monitor = await db.uptimeMonitor.$getById(id)
  if (!monitor)
    return null
  const derived = await deriveMonitors([monitor])
  const availability = await availabilityBatch([monitor.id], 30)
  const open = await db.uptimeIncident.$list(
    {
      where: { monitor_id: id, end_time: null },
      orderBy: { start_time: 'desc' },
      take: 1,
    },
    {
      select: {
        id: true,
        start_time: true,
        reason: true,
        checks: true,
      },
    },
  )
  const incident = open[0]
  return {
    ...toMonitorRow(monitor, derived.get(monitor.id), availability.get(monitor.id) ?? null),
    config: monitor.config,
    streak_reset_time: monitor.streak_reset_time,
    next_check_time: monitor.next_check_time,
    create_time: monitor.create_time,
    update_time: monitor.update_time,
    open_incident: incident
      ? {
          id: incident.id,
          start_time: incident.start_time,
          reason: incident.reason,
          checks: incident.checks,
        }
      : null,
  }
}

/**
 * 状态条：一格对应一次检查，取最近 UPTIME_STATUS_BAR_CHECK_LIMIT 次按时间升序；
 * 尚未铺满的格子由前端按容器宽度在右侧补灰槽，从未检查过的监控项返回空段
 */
export async function getUptimeStatusBars(monitorIds: number[]): Promise<UptimeBar[]> {
  if (monitorIds.length === 0)
    return []
  const tz = getCronTimezone()
  const byMonitor = new Map<number, UptimeSegment[]>()
  for (const id of monitorIds) {
    // 全历史开窗会扫描每个监控项的全部明细，逐项走 [monitor_id, check_time] 索引 + LIMIT 取最近检查
    const rows = await db.$queryRaw<Array<{ check_time: string, ok: number, latency: number, status_code: number, error: string }>>`
      SELECT check_time, ok, latency, status_code, error
      FROM uptimeCheck
      WHERE monitor_id = ${id}
      ORDER BY check_time DESC
      LIMIT ${UPTIME_STATUS_BAR_CHECK_LIMIT}
    `
    if (rows.length === 0)
      continue
    const segments: UptimeSegment[] = []
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]
      const time = new Date(String(row.check_time))
      segments.push({
        id: dateToString(time),
        label: `${formatZonedDay(time, tz)} ${formatZonedTime(time, tz)}`,
        status: row.ok === 1
          ? 'ok'
          : 'down',
        description: row.ok === 1
          ? `耗时 ${row.latency} ms`
          : row.error || (row.status_code
            ? `HTTP ${row.status_code}`
            : '检查失败'),
      })
    }
    byMonitor.set(id, segments)
  }
  return monitorIds.map(id => ({ monitor_id: id, segments: byMonitor.get(id) ?? [] }))
}

export interface UptimeStats {
  availability: number | null
  avg_latency: number | null
  incident_count: number
}

export async function getUptimeStats(id: number, range: UptimeRange): Promise<UptimeStats> {
  const now = new Date()
  let total = 0
  let failed = 0
  let latencySum = 0
  let successCount = 0
  let windowStart: Date
  if (range === '24h') {
    windowStart = new Date(now.getTime() - DAY_MS)
    const rows = await db.$queryRaw<Array<{ total: number, failed: number, latency_sum: number, success: number }>>`
      SELECT COUNT(*) AS total,
             SUM(1 - ok) AS failed,
             SUM(CASE WHEN ok = 1 THEN latency ELSE 0 END) AS latency_sum,
             SUM(ok) AS success
      FROM uptimeCheck
      WHERE monitor_id = ${id} AND check_time >= ${windowStart}
    `
    const row = rows[0]
    if (row) {
      total = Number(row.total)
      failed = Number(row.failed)
      latencySum = Number(row.latency_sum ?? 0)
      successCount = Number(row.success ?? 0)
    }
  }
  else {
    // 枚举值即天数前缀，7d 起统一走日聚合的整日窗口
    const days = Number.parseInt(range, 10)
    windowStart = localDayStart(new Date(now.getTime() - (days - 1) * DAY_MS), getCronTimezone())
    const rows = await db.uptimeDaily.$list(
      {
        where: {
          monitor_id: id,
          day: { gte: windowStart },
        },
      },
      {
        select: {
          total: true,
          failed: true,
          latency_sum: true,
          success: true,
        },
      },
    )
    for (const row of rows) {
      total += row.total
      failed += row.failed
      latencySum += row.latency_sum
      successCount += row.success
    }
  }
  const incidentCount = await db.uptimeIncident.count({
    where: {
      monitor_id: id,
      start_time: { lte: now },
      OR: [
        { end_time: null },
        {
          end_time: { gte: windowStart },
        },
      ],
    },
  })
  return {
    availability: total > 0
      ? Math.round((total - failed) / total * 10000) / 100
      : null,
    avg_latency: successCount > 0
      ? Math.round(latencySum / successCount)
      : null,
    incident_count: incidentCount,
  }
}

export async function getIncidentsPage(id: number, page: string, size: string) {
  const result = await db.uptimeIncident.$page({
    where: { monitor_id: id },
    orderBy: { start_time: 'desc' },
    page,
    size,
  })
  const now = Date.now()
  return {
    ...result,
    data: result.data.map(row => ({
      id: row.id,
      start_time: row.start_time,
      end_time: row.end_time,
      end_reason: row.end_reason,
      duration_ms: (row.end_time
        ? row.end_time.getTime()
        : now) - row.start_time.getTime(),
      reason: row.reason,
      checks: row.checks,
    })),
  }
}

export async function getChecksPage(id: number, page: string, size: string) {
  const result = await db.uptimeCheck.$page({
    where: { monitor_id: id },
    orderBy: { check_time: 'desc' },
    page,
    size,
  })
  return {
    ...result,
    data: result.data.map(row => ({
      id: row.id,
      check_time: row.check_time,
      ok: row.ok,
      latency: row.latency,
      status_code: row.status_code,
      error: row.error,
    })),
  }
}

/**
 * 渠道删除引用检查：alert_channels 逗号串匹配
 */
export async function countMonitorsByAlertChannel(channelId: number): Promise<number> {
  const rows = await db.$queryRaw<{ count: number }[]>`
    SELECT COUNT(*) AS count
    FROM uptimeMonitor
    WHERE ',' || alert_channels || ',' LIKE ${`%,${channelId},%`}
  `
  return Number(rows[0]?.count ?? 0)
}
