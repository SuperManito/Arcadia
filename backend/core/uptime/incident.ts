import type { uptimeIncidentModel, uptimeMonitorModel } from '../../db'
import type { UptimeCheckResult, UptimeIncidentEndReason } from '../type/uptime'
import db from '../../db'
import { SocketEvent } from '../type/socket'
import { socketCommon } from '../../server/socketCommon'
import { logger } from '../../utils/logger'
import { applyMonitorEvent, suppressPendingEvent } from './notify'

// Prisma.TransactionClient 不含 $ 扩展方法，取 $transaction 回调实参的推导类型
type UptimeTx = Parameters<Parameters<typeof db.$transaction>[0]>[0]

// 状态跃迁即时广播，不等告警队列的 15-60s 合并
function emitStatusChange(monitorId: number): void {
  socketCommon.emit(SocketEvent.UPTIME_STATUS, { monitorId })
}

/**
 * 从新到旧累计连续失败，遇成功行或盲区断链即停
 */
export function failureChain<T extends { ok: number, check_time: Date, error?: string }>(rows: T[], intervalMin: number): T[] {
  const chain: T[] = []
  const gapLimitMs = (2 * intervalMin + 1) * 60_000
  let prev: Date | null = null
  for (const row of rows) {
    if (row.ok === 1)
      break
    if (prev && prev.getTime() - row.check_time.getTime() > gapLimitMs)
      break
    chain.push(row)
    prev = row.check_time
  }
  return chain
}

/**
 * 关闭进行中故障（停用/改目标），不发通知并抑制已排队事件；
 * 传入 tx 时抑制先于提交生效，回滚后由补偿扫描重新入队
 */
export async function closeOpenIncidents(monitorIds: number[], reason: UptimeIncidentEndReason, tx?: UptimeTx): Promise<number> {
  if (monitorIds.length === 0)
    return 0
  const client: UptimeTx = tx ?? db
  const open = await client.uptimeIncident.$list({
    where: {
      monitor_id: { in: monitorIds },
      end_time: null,
    },
  })
  const now = new Date()
  for (const incident of open) {
    await client.uptimeIncident.$updateById({
      id: incident.id,
      data: {
        end_time: now,
        end_reason: reason,
        down_notified_at: incident.down_notified_at ?? now,
        recover_notified_at: incident.recover_notified_at ?? now,
      },
    })
    suppressPendingEvent(incident.id)
  }
  return open.length
}

/**
 * 检查落库后的状态机跃迁：明细已是事实源，本函数失败仅记日志、下一轮自愈
 */
export async function applyCheckOutcome(monitor: uptimeMonitorModel, result: UptimeCheckResult): Promise<void> {
  const monitorId = monitor.id
  const checkTime = new Date(result.started_at)
  const open = await db.uptimeIncident.findFirst({
    where: { monitor_id: monitorId, end_time: null },
  })
  if (result.ok) {
    if (!open) {
      // 宕机之外仅推黄→绿的翻转：上一条检查失败、本条转绿才算状态变化，持续全绿不发事件
      const recent = await db.uptimeCheck.$list({
        where: {
          monitor_id: monitorId,
        },
        orderBy: { check_time: 'desc' },
        take: 2,
      })
      if (recent[1]?.ok === 0)
        emitStatusChange(monitorId)
      return
    }
    const closed = await db.uptimeIncident.updateMany({
      where: { id: open.id, end_time: null },
      data: { end_time: checkTime, end_reason: 'recovered' },
    })
    if (closed.count === 0)
      return
    emitStatusChange(monitorId)
    logger.info('[健康监测] 监控项恢复', JSON.stringify({ id: monitorId, name: monitor.name }))
    applyMonitorEvent({
      kind: 'recover',
      monitor,
      incident: Object.assign({}, open, { end_time: checkTime }) as uptimeIncidentModel,
    })
    return
  }
  if (open) {
    await db.uptimeIncident.$updateById({
      id: open.id,
      data: {
        checks: { increment: 1 },
      },
    })
    return
  }
  const rows = await db.uptimeCheck.$list({
    where: {
      monitor_id: monitorId,
      ...(monitor.streak_reset_time
        ? {
            check_time: { gte: monitor.streak_reset_time },
          }
        : {}),
    },
    orderBy: { check_time: 'desc' },
    take: 100,
  })
  const chain = failureChain(rows, monitor.interval)
  if (chain.length < monitor.fail_threshold) {
    // 绿→黄只在一段失败的第一次翻转时推；已在黄态时状态机无变化，不重复发
    if (chain.length === 1 && rows[1]?.ok === 1)
      emitStatusChange(monitorId)
    return
  }
  const first = chain[chain.length - 1]
  const created = await db.uptimeIncident.$create({
    monitor_id: monitorId,
    start_time: first.check_time,
    reason: first.error ?? '',
    checks: chain.length,
  })
  emitStatusChange(monitorId)
  logger.info('[健康监测] 监控项宕机', JSON.stringify({ id: monitorId, name: monitor.name, checks: chain.length }))
  applyMonitorEvent({ kind: 'down', monitor, incident: created })
}
