import type { CpuPoint, CpuTicks, MemPoint, MetricsSnapshot, MetricsStatus } from './type'
import fs from 'node:fs'
import os from 'node:os'
import { isPrimaryNodeInstance } from '../../utils/instanceUtil'
import { logger } from '../../utils/logger'
import { cpuPercent, parseCpuTicks, parseMemInfo } from './proc'

const CAPACITY = 120
const INTERVAL_MS = 5000

const coreCount = os.cpus().length
const cpuSeries: CpuPoint[] = []
const memSeries: MemPoint[] = []

let samplerActive = false
let sampling = false
let cpuBaseline: CpuTicks | null = null
let lastSampledAt = 0
let memTotalBytes: number | null = null

// 失败状态分源维护：单源成功不得在同一轮把另一源翻回"已恢复"
const failing = { cpu: false, memory: false }

interface SampleResult {
  ok: boolean
  err?: unknown
}

function push<T>(buf: T[], item: T) {
  buf.push(item)
  if (buf.length > CAPACITY)
    buf.shift()
}

function markOutcome(source: keyof typeof failing, { ok, err }: SampleResult) {
  if (ok === !failing[source])
    return
  failing[source] = !ok
  const label = source === 'cpu'
    ? 'CPU'
    : '内存'
  if (ok)
    logger.info(`[系统指标] ${label}采样已恢复`)
  else
    logger.error(`[系统指标] ${label}采样失败`, err)
}

async function sampleCpu(now: number): Promise<SampleResult> {
  try {
    const ticks = parseCpuTicks(await fs.promises.readFile('/proc/stat', 'utf8'))
    if (!ticks)
      return { ok: false, err: '未解析到 cpu 汇总行' }
    const percent = cpuBaseline
      ? cpuPercent(cpuBaseline, ticks)
      : null
    cpuBaseline = ticks
    if (percent !== null)
      push(cpuSeries, { timestamp: now, percent })
    return { ok: true }
  }
  catch (err) {
    return { ok: false, err }
  }
}

async function sampleMemory(now: number): Promise<SampleResult> {
  try {
    const mem = parseMemInfo(await fs.promises.readFile('/proc/meminfo', 'utf8'))
    if (mem.total !== null)
      memTotalBytes = mem.total
    if (mem.total === null || mem.available === null)
      return { ok: false, err: '未解析到 MemTotal/MemAvailable' }
    push(memSeries, { timestamp: now, used_bytes: mem.total - mem.available })
    return { ok: true }
  }
  catch (err) {
    return { ok: false, err }
  }
}

async function sample() {
  if (sampling)
    return
  sampling = true
  try {
    // 对齐到整 5 秒边界：时间戳落在 ...:00/:05/:10；同桶重复触发直接跳过，避免亚秒抖动产生零宽度点
    const now = Math.floor(Date.now() / INTERVAL_MS) * INTERVAL_MS
    if (lastSampledAt && now === lastSampledAt)
      return
    // 时钟回拨或大幅前跳（NTP 阶跃校正）都会破坏窗口内均匀节奏假设，整窗重建
    if (lastSampledAt && (now < lastSampledAt || now - lastSampledAt > INTERVAL_MS * 2)) {
      cpuSeries.length = 0
      memSeries.length = 0
      cpuBaseline = null
    }
    lastSampledAt = now
    markOutcome('cpu', await sampleCpu(now))
    markOutcome('memory', await sampleMemory(now))
  }
  finally {
    sampling = false
  }
}

// 每跳重新对齐到下一个整 5 秒边界，用 setTimeout 自校正长期漂移，不再从服务启动时刻起算
function scheduleNextTick() {
  const wait = INTERVAL_MS - (Date.now() % INTERVAL_MS)
  setTimeout(() => {
    void sample()
    scheduleNextTick()
  }, wait)
}

/**
 * 初始化系统指标采样器，需在日志模块之后调用（失败日志走 serverLog）。
 * 守卫只防多实例重复缓冲，不代表支持 cluster——非主实例下接口恒返回 unsupported。
 */
export function initMetricsSampler() {
  if (samplerActive)
    return
  if (process.platform !== 'linux')
    return
  if (!isPrimaryNodeInstance())
    return
  samplerActive = true
  scheduleNextTick()
}

/**
 * 读取整个滚动窗口。序列 slice 出快照返回，调用方拿到的是不可变副本。
 * status 在此派生而非存储：单源失败时旧窗口仍原样返回。
 */
export function getMetricsSnapshot(): MetricsSnapshot {
  const cpu = cpuSeries.slice()
  const memory = memSeries.slice()
  const cpuAt = cpu.length
    ? cpu[cpu.length - 1].timestamp
    : 0
  const memAt = memory.length
    ? memory[memory.length - 1].timestamp
    : 0
  // 两源都有点时取较旧的时间戳，避免健康源抬高新鲜度水位掩盖停更源
  const sampledAt = cpuAt && memAt
    ? Math.min(cpuAt, memAt)
    : Math.max(cpuAt, memAt)
  let status: MetricsStatus = 'ok'
  if (!samplerActive)
    status = 'unsupported'
  else if (failing.cpu || failing.memory)
    status = 'error'
  else if (!cpu.length || !memory.length)
    status = 'warming'
  return {
    status,
    server_time: Date.now(),
    interval_ms: INTERVAL_MS,
    capacity: CAPACITY,
    core_count: coreCount,
    sampled_at: sampledAt || null,
    loadavg: samplerActive
      ? os.loadavg().map(v => Math.round(v * 100) / 100)
      : null,
    cpu: { series: cpu },
    memory: { total_bytes: memTotalBytes, series: memory },
  }
}
