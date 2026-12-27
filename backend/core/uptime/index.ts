import type { uptimeMonitorModel } from '../../db'
import type { MonitorPayloadInput } from './validation'
import db from '../../db'
import { probeUptime } from './checker'
import { closeOpenIncidents } from './incident'
import { initUptime, requestMonitorCheck, triggerMonitorChecks } from './scheduler'
import { validateMonitorPayload, validateProbePayload } from './validation'
import { UPTIME_MANUAL_CONCURRENCY } from '../type/uptime'

export { initUptime }
export {
  countMonitorsByAlertChannel,
  getChecksPage,
  getIncidentsPage,
  getMonitorDetail,
  getMonitorPage,
  getUptimeStats,
  getUptimeStatusBars,
} from './query'
export { validateMonitorStatusFilter } from './validation'

function parseIdList(raw: unknown): number[] {
  const list = Array.isArray(raw)
    ? raw
    : [raw]
  return [
    ...new Set(
      list
        .map(item => Number(item))
        .filter(id => Number.isSafeInteger(id) && id > 0),
    ),
  ]
}

export async function createMonitor(body: MonitorPayloadInput): Promise<number> {
  const payload = await validateMonitorPayload(body)
  const created = await db.uptimeMonitor.$create(payload)
  if (payload.enabled !== 0)
    triggerMonitorChecks([created.id])
  return created.id
}

/**
 * 全量更新；启停/改目标/type/config 变更触发生命周期处置
 */
export async function updateMonitor(body: MonitorPayloadInput & { id?: unknown }): Promise<void> {
  const ids = parseIdList(body.id)
  if (ids.length !== 1)
    throw new Error('监控项 id 无效')
  const id = ids[0]
  const existing = await db.uptimeMonitor.$getById(id)
  if (!existing)
    throw new Error('监控项不存在')
  const payload = await validateMonitorPayload(body, { excludeId: id })
  const data: Record<string, unknown> = {
    name: payload.name,
    type: payload.type,
    target: payload.target,
    config: payload.config,
    interval: payload.interval,
    fail_threshold: payload.fail_threshold,
    notify: payload.notify,
    alert_channels: payload.alert_channels,
    remark: payload.remark,
  }
  if (payload.enabled !== undefined)
    data.enabled = payload.enabled

  const disabling = payload.enabled === 0 && existing.enabled === 1
  const enabling = payload.enabled === 1 && existing.enabled === 0
  const reconfigured = payload.type !== existing.type || payload.target !== existing.target || (payload.type === existing.type && payload.config !== existing.config)
  if (enabling || reconfigured) {
    data.streak_reset_time = new Date()
    data.next_check_time = null
  }
  else if (existing.interval !== payload.interval) {
    data.next_check_time = null
  }
  // 故障关闭与监控项落库同事务，避免关闭成功而更新失败造成状态与故障不一致
  await db.$transaction(async (tx) => {
    if (disabling)
      await closeOpenIncidents([id], 'paused', tx)
    else if (reconfigured)
      await closeOpenIncidents([id], 'reconfigured', tx)
    await tx.uptimeMonitor.$updateById({ id, data })
  })
  if (enabling || reconfigured)
    triggerMonitorChecks([id])
}

export async function deleteMonitors(rawId: unknown): Promise<number> {
  const ids = parseIdList(rawId)
  if (ids.length === 0)
    throw new Error('请选择要删除的监控项')
  return await db.$transaction(async (tx) => {
    const removed = await tx.uptimeMonitor.$deleteById(ids)
    await tx.uptimeCheck.deleteMany({
      where: {
        monitor_id: { in: ids },
      },
    })
    await tx.uptimeDaily.deleteMany({
      where: {
        monitor_id: { in: ids },
      },
    })
    await tx.uptimeIncident.deleteMany({
      where: {
        monitor_id: { in: ids },
      },
    })
    return removed.count
  })
}

export async function setMonitorsEnabled(rawId: unknown, enable: number): Promise<number> {
  const ids = parseIdList(rawId)
  if (ids.length === 0)
    throw new Error('请选择要操作的监控项')
  const monitors = await db.uptimeMonitor.$list({
    where: {
      id: { in: ids },
    },
  })
  const targets = monitors.filter((m: uptimeMonitorModel) => m.enabled !== enable)
  if (targets.length === 0)
    return 0
  const targetIds = targets.map((m: uptimeMonitorModel) => m.id)
  if (enable === 0) {
    await db.$transaction(async (tx) => {
      await closeOpenIncidents(targetIds, 'paused', tx)
      await tx.uptimeMonitor.updateMany({
        where: {
          id: { in: targetIds },
        },
        data: { enabled: 0 },
      })
    })
  }
  else {
    await db.uptimeMonitor.updateMany({
      where: {
        id: { in: targetIds },
      },
      data: {
        enabled: 1,
        streak_reset_time: new Date(),
        next_check_time: null,
      },
    })
    triggerMonitorChecks(targetIds)
  }
  return targetIds.length
}

let manualRunning = 0
const manualWaiters: Array<() => void> = []

/**
 * 手动探测与调度探测共用出站资源：有界并发防连点堆积子进程与连接；
 * 释放时优先把槽位移交队首，避免新请求抢跑造成超限
 */
async function acquireManualSlot(): Promise<void> {
  if (manualRunning < UPTIME_MANUAL_CONCURRENCY) {
    manualRunning++
    return
  }
  await new Promise<void>(resolve => manualWaiters.push(resolve))
}

function releaseManualSlot(): void {
  const next = manualWaiters.shift()
  if (next)
    next()
  else
    manualRunning--
}

/**
 * 手动立即检测：按已存配置探测并落库、进状态机，但不改动调度的 next_check_time；
 * 停用项不记录也不探测，避免与 paused 派生状态矛盾
 */
export async function runStoredMonitor(id: unknown) {
  const ids = parseIdList(id)
  if (ids.length !== 1)
    throw new Error('监控项 id 无效')
  const monitor = await db.uptimeMonitor.$getById(ids[0])
  if (!monitor)
    throw new Error('监控项不存在')
  if (monitor.enabled !== 1)
    throw new Error('监控项已停用，启用后才会记录检测')
  await acquireManualSlot()
  let result
  try {
    result = await requestMonitorCheck(monitor.id)
  }
  finally {
    releaseManualSlot()
  }
  if (!result)
    throw new Error('该监控项正在检测中，请稍后重试')
  return {
    ok: result.ok,
    latency: result.latency,
    status_code: result.status_code,
    error: result.error,
  }
}

export async function probeSubmitted(raw: unknown) {
  const input = validateProbePayload(raw)
  await acquireManualSlot()
  let result
  try {
    result = await probeUptime(input)
  }
  finally {
    releaseManualSlot()
  }
  return {
    ok: result.ok,
    latency: result.latency,
    status_code: result.status_code,
    error: result.error,
  }
}
