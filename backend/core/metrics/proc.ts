import type { CpuTicks, MemInfo } from './type'

/**
 * 解析 /proc/stat 首行（全核累计 ticks）。
 * guest 与 guest_nice 不参与计算：proc(5) 说明 guest 时间已计入 user，再加会双计；
 * iowait 计入 idle、steal 计入 busy，与 top/sar 口径一致。
 */
export function parseCpuTicks(raw: string): CpuTicks | null {
  const line = raw.slice(0, raw.indexOf('\n'))
  if (!line.startsWith('cpu '))
    return null
  const f = line.trim().split(/\s+/).slice(1).map(Number)
  const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = f
  return {
    idle: idle + iowait,
    nonIdle: user + nice + system + irq + softirq + steal,
  }
}

/**
 * 两次快照的忙时占比，归一化 0–100、保留一位小数。
 * dTotal <= 0 覆盖计数器倒退，dIdle < 0 覆盖 proc(5) 注明的 iowait 回退——
 * 不拦的话钳位会把负增量画成虚假的 100%，返回 null 丢点、保留新基线。
 */
export function cpuPercent(prev: CpuTicks, next: CpuTicks): number | null {
  const dTotal = (next.idle + next.nonIdle) - (prev.idle + prev.nonIdle)
  const dIdle = next.idle - prev.idle
  if (dTotal <= 0 || dIdle < 0)
    return null
  return Math.round(Math.min(100, Math.max(0, ((dTotal - dIdle) / dTotal) * 100)) * 10) / 10
}

/**
 * 解析 /proc/meminfo 的 MemTotal / MemAvailable（kB 实为 KiB，必须 ×1024）。
 * 已用口径是 MemTotal − MemAvailable；用 MemFree 会把可回收 page cache 算成已用。
 * MemAvailable 自 Linux 3.14 起存在，缺失按解析失败处理，不做启发式回退。
 */
const MEM_TOTAL_RE = /^MemTotal:\s+(\d+) kB$/m
const MEM_AVAILABLE_RE = /^MemAvailable:\s+(\d+) kB$/m

export function parseMemInfo(raw: string): MemInfo {
  const pick = (re: RegExp): number | null => {
    const match = raw.match(re)
    return match
      ? Number(match[1]) * 1024
      : null
  }
  return {
    total: pick(MEM_TOTAL_RE),
    available: pick(MEM_AVAILABLE_RE),
  }
}
