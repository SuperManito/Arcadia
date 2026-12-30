import type { UptimeCurrentStatus, UptimeProbeInput } from '../type/uptime'
import net from 'node:net'
import { cleanProperties, validateObject } from '../../utils'
import db from '../../db'
import { normalizeTaskAlertChannelIds, parseTaskAlertChannelIds } from '../cron/alertChannel'
import {
  UPTIME_CONFIG_MAX_LENGTH,
  UPTIME_FAIL_THRESHOLD_MAX,
  UPTIME_FAIL_THRESHOLD_MIN,
  UPTIME_INTERVAL_MAX,
  UPTIME_INTERVAL_MIN,
  UPTIME_KEYWORD_MAX_LENGTH,
  UPTIME_NAME_MAX_LENGTH,
  UPTIME_REMARK_MAX_LENGTH,
  UPTIME_STATUSES,
  UPTIME_TARGET_MAX_LENGTH,
  UPTIME_TYPES,
  UptimeType,
} from '../type/uptime'

export interface MonitorPayloadInput {
  name?: unknown
  type?: unknown
  target?: unknown
  config?: unknown
  interval?: unknown
  fail_threshold?: unknown
  notify?: unknown
  alert_channels?: unknown
  remark?: unknown
  enabled?: unknown
}

export interface CleanedMonitorPayload {
  name: string
  type: UptimeType
  target: string
  config: string
  interval: number
  fail_threshold: number
  notify: number
  alert_channels: string
  remark: string
  enabled?: number
}

function validateTarget(type: UptimeType, raw: unknown): string {
  const target = typeof raw === 'string'
    ? raw.trim()
    : ''
  if (!target)
    throw new Error('目标地址不能为空')
  if (target.length > UPTIME_TARGET_MAX_LENGTH)
    throw new Error(`目标地址长度不能超过 ${UPTIME_TARGET_MAX_LENGTH} 个字符`)
  if (type === UptimeType.HTTP) {
    let url: URL
    try {
      url = new URL(target)
    }
    catch {
      throw new Error('目标地址无效（需以 http:// 或 https:// 开头）')
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      throw new Error('目标地址无效（需以 http:// 或 https:// 开头）')
    if (!url.hostname)
      throw new Error('目标地址无效（缺少主机名）')
    return url.toString()
  }
  if (/[:/]/.test(target) && !net.isIP(target)) {
    throw new Error(type === UptimeType.PING
      ? '目标地址无效（Ping 目标填写主机名或 IP）'
      : '目标地址无效（TCP 目标填写主机名或 IP，不含端口）')
  }
  return target
}

/**
 * config 按类型专属键白名单清洗，未知键静默剔除
 */
function validateConfig(type: UptimeType, raw: unknown): string {
  let source: unknown = raw ?? {}
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source)
    }
    catch {
      throw new Error('检查配置无效：JSON 解析失败')
    }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source))
    throw new Error('检查配置无效：必须是对象')
  const record = source as Record<string, unknown>
  let cleaned: Record<string, unknown>
  if (type === UptimeType.PING) {
    cleaned = {}
  }
  else if (type === UptimeType.TCP) {
    validateObject(cleanProperties(record, ['port']), {
      port: [true, 'number'],
    }, '检查配置')
    const port = Number(record.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('端口无效（参数值类型错误）')
    cleaned = { port }
  }
  else {
    validateObject(cleanProperties(record, [
      'method',
      'tls_verify',
      'accept_redirects',
      'keyword',
    ]), {
      method: [
        false,
        ['GET', 'HEAD'],
      ],
      tls_verify: [false, 'boolean'],
      accept_redirects: [false, 'boolean'],
      keyword: [false, 'string'],
    }, '检查配置')
    const keyword = typeof record.keyword === 'string'
      ? record.keyword.trim().slice(0, UPTIME_KEYWORD_MAX_LENGTH)
      : ''
    cleaned = {
      method: record.method === 'HEAD'
        ? 'HEAD'
        : 'GET',
      tls_verify: record.tls_verify !== false,
      accept_redirects: record.accept_redirects !== false,
      keyword,
    }
  }
  const json = JSON.stringify(cleaned)
  if (json.length > UPTIME_CONFIG_MAX_LENGTH)
    throw new Error(`检查配置超出长度上限（${UPTIME_CONFIG_MAX_LENGTH}）`)
  return json
}

async function validateAlertChannels(raw: unknown): Promise<string> {
  const normalized = normalizeTaskAlertChannelIds(raw)
  const ids = parseTaskAlertChannelIds(normalized)
  if (ids.length === 0)
    return ''
  const channels = await db.notificationChannel.$list({
    where: {
      id: { in: ids },
    },
  }, {
    select: { id: true },
  })
  const existing = new Set(channels.map(c => c.id))
  const missing = ids.filter(id => !existing.has(id))
  if (missing.length > 0)
    throw new Error(`告警渠道 ${missing.join('、')} 不存在`)
  return normalized
}

function validateInterval(raw: unknown): number {
  const interval = Number(raw)
  if (!Number.isInteger(interval) || interval < UPTIME_INTERVAL_MIN || interval > UPTIME_INTERVAL_MAX)
    throw new Error(`检查间隔需为 ${UPTIME_INTERVAL_MIN}-${UPTIME_INTERVAL_MAX} 分钟内的整数`)
  return interval
}

function validateFailThreshold(raw: unknown): number {
  const threshold = Number(raw)
  if (!Number.isInteger(threshold) || threshold < UPTIME_FAIL_THRESHOLD_MIN || threshold > UPTIME_FAIL_THRESHOLD_MAX)
    throw new Error(`宕机判定阈值超出范围（${UPTIME_FAIL_THRESHOLD_MIN}-${UPTIME_FAIL_THRESHOLD_MAX}）`)
  return threshold
}

export async function validateMonitorPayload(
  body: MonitorPayloadInput,
  options?: { excludeId?: number },
): Promise<CleanedMonitorPayload> {
  const name = typeof body.name === 'string'
    ? body.name.trim()
    : ''
  if (!name)
    throw new Error('监控项名称不能为空')
  if (name.length > UPTIME_NAME_MAX_LENGTH)
    throw new Error(`监控项名称长度不能超过 ${UPTIME_NAME_MAX_LENGTH} 个字符`)

  const type = body.type as UptimeType
  if (!UPTIME_TYPES.includes(type))
    throw new Error('检查类型无效')
  const target = validateTarget(type, body.target)
  const config = validateConfig(type, body.config)
  const interval = validateInterval(body.interval)
  const fail_threshold = validateFailThreshold(body.fail_threshold)

  const notify = Number(body.notify ?? 1)
  if (notify !== 0 && notify !== 1)
    throw new Error('消息中心通知开关无效')

  const remark = typeof body.remark === 'string'
    ? body.remark.trim()
    : ''
  if (remark.length > UPTIME_REMARK_MAX_LENGTH)
    throw new Error(`备注长度不能超过 ${UPTIME_REMARK_MAX_LENGTH} 个字符`)

  const alert_channels = await validateAlertChannels(body.alert_channels)

  const duplicated = await db.uptimeMonitor.findFirst({
    where: {
      name,
      ...(options?.excludeId !== undefined
        ? {
            id: { not: options.excludeId },
          }
        : {}),
    },
    select: { id: true },
  })
  if (duplicated)
    throw new Error('监控项名称已存在')

  const payload: CleanedMonitorPayload = {
    name,
    type,
    target,
    config,
    interval,
    fail_threshold,
    notify,
    alert_channels,
    remark,
  }
  if (body.enabled !== undefined) {
    const enabled = Number(body.enabled)
    if (enabled !== 0 && enabled !== 1)
      throw new Error('启用状态无效')
    payload.enabled = enabled
  }
  return payload
}

/**
 * 列表 status 过滤只接受派生状态枚举；派生值不在 where 白名单里，静默丢弃等于过滤失效
 */
export function validateMonitorStatusFilter(raw: unknown): string | undefined {
  if (raw === undefined || raw === '')
    return undefined
  const status = String(raw)
  if (!UPTIME_STATUSES.includes(status as UptimeCurrentStatus))
    throw new Error('参数 status 无效')
  return status
}

/**
 * 试测载荷：字段名对齐创建接口，只校验求值所需的三项
 */
export function validateProbePayload(raw: unknown): UptimeProbeInput {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {}
  const type = body.type as UptimeType
  if (!UPTIME_TYPES.includes(type))
    throw new Error('检查类型无效')
  const target = validateTarget(type, body.target)
  const config = validateConfig(type, body.config)
  return {
    type,
    target,
    config: JSON.parse(config) as UptimeProbeInput['config'],
  }
}
