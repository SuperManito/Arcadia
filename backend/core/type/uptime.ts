export enum UptimeType {
  HTTP = 'http',
  TCP = 'tcp',
  PING = 'ping',
}

export const UPTIME_TYPES = Object.values(UptimeType)

// 下限 1 是调度每分钟 tick 的粒度极限，上限取一天
export const UPTIME_INTERVAL_MIN = 1
export const UPTIME_INTERVAL_MAX = 1440
export const UPTIME_FAIL_THRESHOLD_MIN = 1
export const UPTIME_FAIL_THRESHOLD_MAX = 5

export type UptimeStatus = 'ok' | 'degraded' | 'down' | 'nodata'
export type UptimeCurrentStatus = UptimeStatus | 'paused'
export const UPTIME_STATUSES: UptimeCurrentStatus[] = [
  'ok',
  'degraded',
  'down',
  'nodata',
  'paused',
]
export type UptimeIncidentEndReason = 'recovered' | 'paused' | 'reconfigured'

export enum UptimeRange {
  H24 = '24h',
  D7 = '7d',
  D30 = '30d',
  D90 = '90d',
  Y1 = '365d',
}

export const UPTIME_RANGES: string[] = Object.values(UptimeRange)

export interface UptimeHttpConfig {
  method: 'GET' | 'HEAD'
  tls_verify: boolean
  accept_redirects: boolean
  keyword: string
}

export interface UptimeTcpConfig {
  port: number
}

export type UptimePingConfig = Record<string, never>

export type UptimeConfig = UptimeHttpConfig | UptimeTcpConfig | UptimePingConfig

export interface UptimeProbeInput {
  type: UptimeType
  target: string
  /** 已清洗对象或库中原样 JSON 串，probeUptime 内部统一归一 */
  config: UptimeConfig | string
}

export interface UptimeCheckResult {
  ok: boolean
  latency: number
  status_code: number
  error: string
  started_at: number
}

export interface UptimeSegment {
  /** 检查时刻，同一记录跨请求稳定，可作元素 key */
  id: string
  label: string
  status: UptimeStatus
  description: string
}

export interface UptimeBar {
  monitor_id: number
  segments: UptimeSegment[]
}

export const UPTIME_CHECK_TIMEOUT_MS = 10_000
export const UPTIME_HTTP_BODY_LIMIT_BYTES = 1_048_576
export const UPTIME_ERROR_MAX_LENGTH = 200
export const UPTIME_NAME_MAX_LENGTH = 50
export const UPTIME_TARGET_MAX_LENGTH = 500
export const UPTIME_KEYWORD_MAX_LENGTH = 100
export const UPTIME_REMARK_MAX_LENGTH = 200
export const UPTIME_CONFIG_MAX_LENGTH = 2000
export const UPTIME_GLOBAL_CONCURRENCY = 8
export const UPTIME_MANUAL_CONCURRENCY = 2
export const UPTIME_STATUS_BAR_MAX_IDS = 200
export const UPTIME_STATUS_BAR_CHECK_LIMIT = 100
export const UPTIME_NOTIFY_QUIET_MS = 15_000
export const UPTIME_NOTIFY_MAX_WAIT_MS = 60_000
export const UPTIME_PUSH_RETRY_DELAYS_MS = [30_000, 120_000]
/** 状态条容量的 10 倍：清理后每项仍保有一整条铺满的明细 */
export const UPTIME_CHECK_KEEP_ROWS = UPTIME_STATUS_BAR_CHECK_LIMIT * 10
/** 24h 统计走明细滑窗，条数保底之外按天数留外沿，短 interval 也不会缺数 */
export const UPTIME_CHECK_KEEP_MIN_DAYS = 2
/** 覆盖最长 365 天统计窗口并留边界日余量 */
export const UPTIME_DAILY_KEEP_DAYS = 400
