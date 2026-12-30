export interface CpuTicks {
  idle: number
  nonIdle: number
}

export interface MemInfo {
  total: number | null
  available: number | null
}

export interface CpuPoint {
  timestamp: number
  percent: number
}

export interface MemPoint {
  timestamp: number
  used_bytes: number
}

export type MetricsStatus = 'unsupported' | 'warming' | 'ok' | 'error'

export interface MetricsSnapshot {
  status: MetricsStatus
  server_time: number
  interval_ms: number
  capacity: number
  core_count: number
  sampled_at: number | null
  loadavg: number[] | null
  cpu: { series: CpuPoint[] }
  memory: { total_bytes: number | null, series: MemPoint[] }
}
