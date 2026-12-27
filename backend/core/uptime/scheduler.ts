import type { uptimeMonitorModel } from '../../db'
import type { UptimeCheckResult, UptimeType } from '../type/uptime'
import db from '../../db'
import { isPrimaryNodeInstance } from '../../utils/instanceUtil'
import { logger } from '../../utils/logger'
import { getCronTimezone, setTask } from '../cron/engine'
import { UPTIME_GLOBAL_CONCURRENCY } from '../type/uptime'
import { normalizeUptimeConfig, probeUptime } from './checker'
import { applyCheckOutcome } from './incident'
import { compensateUptimeNotifications } from './notify'
import { localDayStart } from './tz'

const UPTIME_TICK_ID = 'UPTIME_TICK'
const pending = new Set<number>()
const queue: number[] = []
let runningSlots = 0

/**
 * 注册每分钟 tick；多进程部署时仅主实例注册，防止双份探测
 */
export async function initUptime(): Promise<void> {
  if (!isPrimaryNodeInstance()) {
    logger.info('[健康监测] 非主实例，跳过调度注册')
    return
  }
  setTask(UPTIME_TICK_ID, '* * * * *', () => {
    onTick().catch((e: any) => logger.error('[健康监测] tick 执行异常', e))
  })
  logger.info('[健康监测] 监测调度初始化完成')
}

/**
 * 分钟槽判定，避免 tick 抖动使实际间隔随机 +1 分钟
 */
export function isDue(monitor: Pick<uptimeMonitorModel, 'next_check_time' | 'interval'>, slot: number): boolean {
  if (!monitor.next_check_time)
    return true
  const due = monitor.next_check_time.getTime()
  return due <= slot || due - slot > monitor.interval * 60_000
}

async function onTick(): Promise<void> {
  try {
    const slot = Math.round(Date.now() / 60_000) * 60_000
    const monitors = await db.uptimeMonitor.$list({
      where: { enabled: 1 },
    })
    for (const monitor of monitors) {
      if (pending.has(monitor.id) || !isDue(monitor, slot))
        continue
      pending.add(monitor.id)
      queue.push(monitor.id)
      try {
        // 不用 $updateById：@updatedAt 会让每轮调度都把 update_time 刷成噪音
        await db.$executeRaw`UPDATE uptimeMonitor SET next_check_time = ${new Date(slot + monitor.interval * 60_000)} WHERE id = ${monitor.id}`
      }
      catch (e: any) {
        // 单条写失败不能中断本轮，否则其余到期监控项全部顺延一分钟
        logger.error('[健康监测] 更新下次检查时间失败', JSON.stringify({ id: monitor.id }), e)
      }
    }
  }
  finally {
    // 入队中途抛错也要放行已排队项，否则检查会停摆到下一分钟
    pump()
    compensateUptimeNotifications().catch((e: any) => logger.error('[健康监测] 通知补偿异常', e))
  }
}

/**
 * 启用/改配置/新建后即时补跑，不等下一个分钟槽；与 tick 共用 pending 与全局并发，
 * 批量启用由并发闸门自然限速
 */
export function triggerMonitorChecks(monitorIds: number[]): void {
  for (const id of monitorIds) {
    if (pending.has(id))
      continue
    pending.add(id)
    queue.push(id)
  }
  pump()
}

/**
 * 手动立即检测：走完整落库链路；tick 在途时返回 null 由调用方提示稍后重试
 */
export async function requestMonitorCheck(monitorId: number): Promise<UptimeCheckResult | null> {
  if (pending.has(monitorId))
    return null
  pending.add(monitorId)
  try {
    return await runMonitorCheck(monitorId)
  }
  finally {
    pending.delete(monitorId)
  }
}

function pump(): void {
  while (runningSlots < UPTIME_GLOBAL_CONCURRENCY && queue.length > 0) {
    const monitorId = queue.shift() as number
    runningSlots++
    runMonitorCheck(monitorId)
      .catch((e: any) => logger.error('[健康监测] 检查流程异常', e))
      .finally(() => {
        pending.delete(monitorId)
        runningSlots--
        pump()
      })
  }
}

/**
 * 调度专用单次检查：探测后落库并驱动状态机，停用/删除竞态由事务内复核兜底
 */
export async function runMonitorCheck(monitorId: number): Promise<UptimeCheckResult | null> {
  const monitor = await db.uptimeMonitor.$getById(monitorId)
  if (!monitor || monitor.enabled !== 1)
    return null
  const result = await probeUptime({
    type: monitor.type as UptimeType,
    target: monitor.target,
    config: normalizeUptimeConfig(monitor.type, monitor.config),
  })
  const fresh = await recordCheck(monitor, result)
  if (fresh) {
    await applyCheckOutcome(fresh, result).catch((e: any) => logger.error('[健康监测] 状态跃迁异常', e))
  }
  return result
}

/**
 * 明细与日聚合同事务落库；过期结果（删除/停用/改目标在途）整条丢弃，
 * 成功时返回事务内复核的新行
 */
async function recordCheck(monitor: uptimeMonitorModel, result: UptimeCheckResult): Promise<uptimeMonitorModel | null> {
  const checkTime = new Date(result.started_at)
  const ok = result.ok ? 1 : 0
  const day = localDayStart(checkTime, getCronTimezone())
  try {
    return await db.$transaction(async (tx) => {
      const fresh = await tx.uptimeMonitor.$getById(monitor.id)
      if (!fresh) {
        logger.warn('[健康监测] 监控项已删除，丢弃检查结果', JSON.stringify({ id: monitor.id }))
        return null
      }
      // streak_reset_time 早于探测开始时间的编辑发生在读取快照之后，需比对探测所用配置本身
      if (fresh.enabled !== 1 || (fresh.streak_reset_time && fresh.streak_reset_time > checkTime)
        || fresh.type !== monitor.type || fresh.target !== monitor.target || fresh.config !== monitor.config) {
        return null
      }
      await tx.uptimeCheck.$create({
        monitor_id: monitor.id,
        check_time: checkTime,
        ok,
        latency: result.latency,
        status_code: result.status_code,
        error: result.error,
      })
      const latency = ok ? result.latency : 0
      await tx.$executeRaw`
        INSERT INTO uptimeDaily (monitor_id, day, total, failed, latency_sum, success, latency_max)
        VALUES (${monitor.id}, ${day}, 1, ${1 - ok}, ${latency}, ${ok}, ${latency})
        ON CONFLICT (monitor_id, day) DO UPDATE SET
          total = total + 1,
          failed = failed + ${1 - ok},
          latency_sum = latency_sum + ${latency},
          success = success + ${ok},
          latency_max = MAX(latency_max, ${latency})
      `
      // 原生更新避免 @updatedAt 被每次检查刷成噪音
      await tx.$executeRaw`UPDATE uptimeMonitor SET last_check_time = ${checkTime} WHERE id = ${monitor.id}`
      return fresh
    })
  }
  catch (e: any) {
    logger.error('[健康监测] 检查结果落库失败', e)
    return null
  }
}
