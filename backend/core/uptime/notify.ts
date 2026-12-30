import type { uptimeIncidentModel, uptimeMonitorModel } from '../../db'
import { MessageCategory, MessageType } from '../type/message'
import { UPTIME_NOTIFY_MAX_WAIT_MS, UPTIME_NOTIFY_QUIET_MS, UPTIME_PUSH_RETRY_DELAYS_MS, UptimeType } from '../type/uptime'
import db from '../../db'
import { parseTaskAlertChannelIds } from '../cron/alertChannel'
import { sendMessage } from '../message'
import { pushChannel } from '../channel/push'
import { dateToString } from '../../utils'
import { logger } from '../../utils/logger'

interface QueuedEvent {
  kind: 'down' | 'recover'
  incidentId: number
  monitorId: number
}

interface PreparedEvent {
  kind: 'down' | 'recover'
  incident: uptimeIncidentModel
  monitor: uptimeMonitorModel
  channelIds: number[]
}

const downQueue: QueuedEvent[] = []
const recoverQueue: QueuedEvent[] = []
const inFlight = new Set<number>()
// 存在永久失效渠道时 markNotified 永远不达成，补偿扫描会无限重派并把失败系统消息刷进消息中心
const NOTIFY_DISPATCH_LIMIT = 3
const failedDispatches = new Map<string, number>()
let quietTimer: NodeJS.Timeout | null = null
let firstQueuedAt = 0

/**
 * 事件入缓冲：静默 15s 或首个事件等满 60s 后合并派发，断网风暴只会各发一条
 */
export function applyMonitorEvent(event: { kind: 'down' | 'recover', monitor: uptimeMonitorModel, incident: uptimeIncidentModel }): void {
  const item: QueuedEvent = { kind: event.kind, incidentId: event.incident.id, monitorId: event.monitor.id }
  const queue = event.kind === 'down'
    ? downQueue
    : recoverQueue
  if (inFlight.has(item.incidentId) || queue.some(e => e.incidentId === item.incidentId))
    return
  inFlight.add(item.incidentId)
  queue.push(item)
  scheduleFlush()
}

/**
 * 生命周期关闭（paused/reconfigured）时撤下尚未派发的事件
 */
export function suppressPendingEvent(incidentId: number): void {
  const removeFrom = (queue: QueuedEvent[]) => {
    const index = queue.findIndex(e => e.incidentId === incidentId)
    if (index >= 0)
      queue.splice(index, 1)
  }
  removeFrom(downQueue)
  removeFrom(recoverQueue)
  inFlight.delete(incidentId)
}

function scheduleFlush(): void {
  const now = Date.now()
  if (firstQueuedAt === 0)
    firstQueuedAt = now
  if (quietTimer)
    clearTimeout(quietTimer)
  if (now - firstQueuedAt >= UPTIME_NOTIFY_MAX_WAIT_MS) {
    quietTimer = null
    void runFlush()
    return
  }
  quietTimer = setTimeout(() => void runFlush(), UPTIME_NOTIFY_QUIET_MS)
}

async function runFlush(): Promise<void> {
  quietTimer = null
  firstQueuedAt = 0
  const downs = downQueue.splice(0)
  const recovers = recoverQueue.splice(0)
  try {
    await Promise.all([
      dispatchKind('down', downs),
      dispatchKind('recover', recovers),
    ])
  }
  catch (e: any) {
    logger.error('[健康监测] 事件派发异常', e)
  }
  if (downQueue.length > 0 || recoverQueue.length > 0)
    scheduleFlush()
}

/**
 * 每个 tick 的补发扫描：派发标记为空且不在内存缓冲中的故障
 */
export async function compensateUptimeNotifications(): Promise<void> {
  try {
    const missedDown = await db.uptimeIncident.$list({
      where: { end_time: null, down_notified_at: null },
    })
    const missedRecover = await db.uptimeIncident.$list({
      where: {
        end_reason: 'recovered',
        recover_notified_at: null,
        end_time: {
          gte: new Date(Date.now() - 24 * 60 * 60 * 1000),
        },
      },
    })
    const monitorIds = [
      ...new Set([
        ...missedDown,
        ...missedRecover,
      ].map(i => i.monitor_id)),
    ]
    if (monitorIds.length === 0)
      return
    const monitors = await db.uptimeMonitor.$list({
      where: {
        id: {
          in: monitorIds,
        },
      },
    })
    const monitorMap = new Map(monitors.map(m => [m.id, m]))
    for (const incident of missedDown) {
      if (inFlight.has(incident.id))
        continue
      const monitor = monitorMap.get(incident.monitor_id)
      if (!monitor || monitor.enabled !== 1)
        continue
      applyMonitorEvent({ kind: 'down', monitor, incident })
    }
    for (const incident of missedRecover) {
      if (inFlight.has(incident.id))
        continue
      const monitor = monitorMap.get(incident.monitor_id)
      if (!monitor)
        continue
      applyMonitorEvent({ kind: 'recover', monitor, incident })
    }
  }
  catch (e: any) {
    logger.error('[健康监测] 通知补偿扫描异常', e)
  }
}

async function dispatchKind(kind: 'down' | 'recover', items: QueuedEvent[]): Promise<void> {
  if (items.length === 0)
    return
  const prepared: PreparedEvent[] = []
  const recaptured: PreparedEvent[] = []
  const rerouted = new Set<number>()
  try {
    for (const item of items) {
      const incident = await db.uptimeIncident.$getById(item.incidentId)
      const monitor = incident
        ? await db.uptimeMonitor.$getById(incident.monitor_id)
        : null
      if (!incident || !monitor)
        continue
      if (kind === 'down') {
        if (incident.down_notified_at || incident.end_reason) {
          // 派发前已恢复或已被生命周期关闭：宕机事件作废
          if (incident.end_reason === 'recovered' && !incident.recover_notified_at && incident.end_time) {
            recaptured.push({
              kind: 'recover',
              incident,
              monitor,
              channelIds: parseTaskAlertChannelIds(monitor.alert_channels),
            })
            continue
          }
          if (!incident.down_notified_at)
            await markNotified(incident.id, 'down')
          continue
        }
      }
      else if (incident.recover_notified_at || incident.end_reason !== 'recovered' || !incident.end_time) {
        if (!incident.recover_notified_at)
          await markNotified(incident.id, 'recover')
        continue
      }
      prepared.push({
        kind,
        incident,
        monitor,
        channelIds: parseTaskAlertChannelIds(monitor.alert_channels),
      })
    }
    if (recaptured.length > 0) {
      for (const event of recaptured) {
        recoverQueue.push({ kind: 'recover', incidentId: event.incident.id, monitorId: event.monitor.id })
        inFlight.add(event.incident.id)
        rerouted.add(event.incident.id)
      }
      scheduleFlush()
    }
    if (prepared.length === 0)
      return

    const messageEvents = prepared.filter(e => e.monitor.notify === 1)
    let messageOk = true
    if (messageEvents.length > 0) {
      messageOk = await sendMergedMessage(kind, messageEvents)
    }

    const channelGroups = new Map<number, PreparedEvent[]>()
    for (const event of prepared) {
      for (const channelId of event.channelIds) {
        const list = channelGroups.get(channelId) ?? []
        list.push(event)
        channelGroups.set(channelId, list)
      }
    }
    const channelResults = new Map<number, boolean>()
    if (channelGroups.size > 0) {
      const channels = await db.notificationChannel.$list({
        where: {
          id: {
            in: [
              ...channelGroups.keys(),
            ],
          },
        },
      })
      const channelMap = new Map(channels.map(c => [c.id, c]))
      await Promise.all([
        ...channelGroups.entries(),
      ].map(async ([channelId, events]) => {
        const channel = channelMap.get(channelId)
        if (!channel) {
          channelResults.set(channelId, true)
          return
        }
        channelResults.set(channelId, await pushWithRetry(channel, buildMergedPayload(kind, events)))
      }))
    }

    for (const event of prepared) {
      const msgDone = event.monitor.notify !== 1 || messageOk
      const pushDone = event.channelIds.every(id => channelResults.get(id) !== false)
      const key = `${kind}:${event.incident.id}`
      if (msgDone && pushDone) {
        failedDispatches.delete(key)
        await markNotified(event.incident.id, kind)
        continue
      }
      const attempts = (failedDispatches.get(key) ?? 0) + 1
      if (attempts < NOTIFY_DISPATCH_LIMIT) {
        failedDispatches.set(key, attempts)
        continue
      }
      failedDispatches.delete(key)
      logger.warn('[健康监测] 通知连续多轮未全部成功，停止重试', JSON.stringify({
        incidentId: event.incident.id,
        kind,
      }))
      await markNotified(event.incident.id, kind)
    }
  }
  finally {
    // 准备或推送链路抛错也必须释放本批标记，否则补偿扫描永久跳过该故障
    for (const item of items) {
      if (!rerouted.has(item.incidentId))
        inFlight.delete(item.incidentId)
    }
  }
}

function buildMergedPayload(kind: 'down' | 'recover', events: PreparedEvent[]): { title: string, content: string } {
  return kind === 'down'
    ? buildDownMessage(events)
    : buildRecoverMessage(events)
}

async function sendMergedMessage(kind: 'down' | 'recover', events: PreparedEvent[]): Promise<boolean> {
  const payload = buildMergedPayload(kind, events)
  try {
    return await sendMessage({
      ...payload,
      category: MessageCategory.UPTIME,
      type: kind === 'down'
        ? MessageType.ERROR
        : MessageType.SUCCESS,
    })
  }
  catch (e: any) {
    logger.error('[健康监测] 消息中心写入失败', e)
    return false
  }
}

async function pushWithRetry(channel: { id: number, name?: string, type: string, config: string }, payload: { title: string, content: string }): Promise<boolean> {
  for (let attempt = 0; attempt <= UPTIME_PUSH_RETRY_DELAYS_MS.length; attempt++) {
    try {
      const result = await pushChannel({ name: channel.name, type: channel.type, config: channel.config }, payload)
      if (result.success)
        return true
      if (attempt < UPTIME_PUSH_RETRY_DELAYS_MS.length) {
        await delay(UPTIME_PUSH_RETRY_DELAYS_MS[attempt])
        continue
      }
      return failPush(channel, result.error ?? '未知错误')
    }
    catch (e: any) {
      if (attempt < UPTIME_PUSH_RETRY_DELAYS_MS.length) {
        await delay(UPTIME_PUSH_RETRY_DELAYS_MS[attempt])
        continue
      }
      return failPush(channel, e.message || e)
    }
  }
  return false
}

function failPush(channel: { id: number, name?: string }, error: unknown): boolean {
  logger.error('[健康监测] 渠道推送失败', JSON.stringify({
    channelId: channel.id,
    channelName: channel.name ?? '',
    error: String(error).slice(0, 200),
  }))
  void sendMessage({
    title: '健康监测告警推送失败',
    content: `渠道：${channel.name ?? channel.id}\n错误：${String(error).slice(0, 200)}`,
    category: MessageCategory.SYSTEM,
    type: MessageType.ERROR,
    skipAlert: true,
  }).catch(() => false)
  return false
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function markNotified(incidentId: number, kind: 'down' | 'recover'): Promise<void> {
  try {
    await db.uptimeIncident.$updateById({
      id: incidentId,
      data: kind === 'down'
        ? {
            down_notified_at: new Date(),
          }
        : {
            recover_notified_at: new Date(),
          },
    })
  }
  catch {
    // 故障行已随监控项删除，无需处理
  }
}

function buildDownMessage(events: PreparedEvent[]): { title: string, content: string } {
  const now = Date.now()
  if (events.length === 1) {
    const event = events[0]
    const lines = [
      `监控项：${event.monitor.name}`,
      `目标：${redactTarget(event.monitor)}`,
      `首次失败：${dateToString(event.incident.start_time)}`,
      `已持续约 ${formatDuration(now - event.incident.start_time.getTime())}`,
      `原因：${event.incident.reason || '未知'}`,
    ]
    return {
      title: `监控项 "${event.monitor.name}" 不可用`,
      content: lines.join('\n'),
    }
  }
  const lines = events.map(event => `- ${event.monitor.name}（${redactTarget(event.monitor)}）：${event.incident.reason || '未知'}`)
  return {
    title: `${events.length} 个监控项不可用`,
    content: lines.join('\n'),
  }
}

function buildRecoverMessage(events: PreparedEvent[]): { title: string, content: string } {
  if (events.length === 1) {
    const event = events[0]
    const end = event.incident.end_time ?? new Date()
    const lines = [
      `监控项：${event.monitor.name}`,
      `目标：${redactTarget(event.monitor)}`,
    ]
    if (!event.incident.down_notified_at)
      lines.push(`首次失败：${dateToString(event.incident.start_time)}`)
    lines.push(
      `不可用时长：${formatDuration(end.getTime() - event.incident.start_time.getTime())}`,
      `期间失败次数：${event.incident.checks} 次`,
      `恢复时间：${dateToString(end)}`,
    )
    return {
      title: `监控项 "${event.monitor.name}" 已恢复`,
      content: lines.join('\n'),
    }
  }
  const lines = events.map((event) => {
    const end = event.incident.end_time ?? new Date()
    return `- ${event.monitor.name}（${redactTarget(event.monitor)}）：不可用 ${formatDuration(end.getTime() - event.incident.start_time.getTime())}`
  })
  return {
    title: `${events.length} 个监控项已恢复`,
    content: lines.join('\n'),
  }
}

/**
 * 通知文案不暴露 userinfo 与 query，避免凭据经消息与渠道外泄
 */
export function redactTarget(monitor: Pick<uptimeMonitorModel, 'type' | 'target' | 'config'>): string {
  if (monitor.type === UptimeType.TCP) {
    const port = parseConfigPort(monitor.config)
    return port
      ? `${monitor.target}:${port}`
      : monitor.target
  }
  if (monitor.type === UptimeType.PING)
    return monitor.target
  try {
    const url = new URL(monitor.target)
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return url.toString()
  }
  catch {
    // 校验层已保证 http 目标为合法 URL，走到这里说明是脏数据，宁可不显示也不回退裸目标
    return '无效的目标地址'
  }
}

function parseConfigPort(config: string): number {
  try {
    const parsed = JSON.parse(config) as { port?: number }
    return Number(parsed.port) || 0
  }
  catch {
    return 0
  }
}

function formatDuration(ms: number): string {
  const totalMinutes = Math.max(1, Math.round(ms / 60_000))
  if (totalMinutes < 60)
    return `${totalMinutes} 分钟`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes > 0
    ? `${hours} 小时 ${minutes} 分钟`
    : `${hours} 小时`
}
