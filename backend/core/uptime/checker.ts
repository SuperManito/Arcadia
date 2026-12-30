import type { Buffer } from 'node:buffer'
import type { Readable } from 'node:stream'
import type { UptimeCheckResult, UptimeConfig, UptimeHttpConfig, UptimeProbeInput, UptimeTcpConfig } from '../type/uptime'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import { execFile } from 'node:child_process'
import axios from 'axios'
import { APP_DIR_PATH } from '../type'
import { UPTIME_CHECK_TIMEOUT_MS, UPTIME_ERROR_MAX_LENGTH, UPTIME_HTTP_BODY_LIMIT_BYTES, UPTIME_KEYWORD_MAX_LENGTH, UptimeType } from '../type/uptime'

const TLS_ERROR_PATTERN = /CERT|UNABLE_TO_VERIFY|SELF_SIGNED|DEPTH_ZERO|HOSTNAME_MISMATCH|ALTNAME|EXPIRED/i

const PING_SCRIPT = path.join(APP_DIR_PATH.SHELL, 'utils/ping.sh')

/**
 * 读取侧配置归一：脏数据按类型默认值兜底，非法 JSON 视为 {}
 */
export function normalizeUptimeConfig(type: string, raw: unknown): UptimeConfig {
  let parsed: Record<string, unknown> | null = null
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    }
    catch {
      parsed = null
    }
  }
  else if (raw && typeof raw === 'object') {
    parsed = raw as Record<string, unknown>
  }
  const data = parsed && typeof parsed === 'object'
    ? parsed
    : {}
  if (type === UptimeType.PING) {
    return {}
  }
  if (type === UptimeType.TCP) {
    const port = Number(data.port)
    return {
      port: Number.isInteger(port) && port >= 1 && port <= 65535
        ? port
        : 0,
    } satisfies UptimeTcpConfig
  }
  return {
    method: data.method === 'HEAD'
      ? 'HEAD'
      : 'GET',
    tls_verify: data.tls_verify !== false,
    accept_redirects: data.accept_redirects !== false,
    keyword: typeof data.keyword === 'string'
      ? data.keyword.slice(0, UPTIME_KEYWORD_MAX_LENGTH)
      : '',
  } satisfies UptimeHttpConfig
}

function truncateError(message: string): string {
  return message.slice(0, UPTIME_ERROR_MAX_LENGTH)
}

function normalizeHttpError(e: any): { error: string, status_code: number } {
  const code = String(e?.code ?? '')
  if (code === 'ECONNREFUSED')
    return { error: '连接被拒绝', status_code: 0 }
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED' || code === 'ERR_CANCELED')
    return { error: `请求超时（${UPTIME_CHECK_TIMEOUT_MS / 1000}s）`, status_code: 0 }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
    return { error: '域名解析失败', status_code: 0 }
  if (TLS_ERROR_PATTERN.test(code) || TLS_ERROR_PATTERN.test(String(e?.message ?? '')))
    return { error: '证书校验失败', status_code: 0 }
  return {
    error: truncateError(String(e?.message ?? e ?? '请求失败')),
    status_code: 0,
  }
}

async function probeHttp(input: UptimeProbeInput, config: UptimeHttpConfig): Promise<UptimeCheckResult> {
  const started = Date.now()
  const fail = (error: string, status_code = 0, at = Date.now()): UptimeCheckResult => ({
    ok: false,
    latency: at - started,
    status_code,
    error: truncateError(error),
    started_at: started,
  })
  let stream: Readable | null = null
  try {
    const response = await axios.request({
      url: input.target,
      method: config.method,
      signal: AbortSignal.timeout(UPTIME_CHECK_TIMEOUT_MS),
      timeout: UPTIME_CHECK_TIMEOUT_MS,
      responseType: 'stream',
      transformResponse: [
        data => data,
      ],
      maxContentLength: -1,
      maxRedirects: config.accept_redirects ? 5 : 0,
      proxy: false,
      httpAgent: new http.Agent({ keepAlive: false }),
      httpsAgent: new https.Agent({ keepAlive: false, rejectUnauthorized: config.tls_verify }),
      validateStatus: () => true,
    })
    stream = response.data as Readable
    const status = Number(response.status)
    const finalUrl = (response.request as { res?: { responseUrl?: string } } | undefined)?.res?.responseUrl
    if (finalUrl && !/^https?:/i.test(finalUrl)) {
      stream.destroy()
      return fail('重定向到非 HTTP 协议', status)
    }
    const okStatus = status >= 200 && status < 300
    let keywordMiss = false
    if (okStatus && config.keyword && config.method !== 'HEAD') {
      const outcome = await matchKeyword(stream, config.keyword)
      if (typeof outcome === 'string')
        return fail(outcome, status, Date.now())
      keywordMiss = !outcome
    }
    else {
      stream.destroy()
    }
    const ended = Date.now()
    if (!okStatus)
      return fail(`HTTP 状态码 ${status}`, status, ended)
    if (keywordMiss)
      return fail('关键字未命中', status, ended)
    return {
      ok: true,
      // 与 probePing 同规：整型毫秒下成功耗时不低于 1，避免自监控场景显示 0 ms
      latency: Math.max(1, ended - started),
      status_code: status,
      error: '',
      started_at: started,
    }
  }
  catch (e: any) {
    stream?.destroy()
    // axios 3xx 在 maxRedirects:0 时走报错分支，状态码仍可取
    const status = Number(e?.response?.status ?? 0)
    if (status >= 300 && status < 400)
      return fail(`HTTP 状态码 ${status}`, status)
    const normalized = normalizeHttpError(e)
    return fail(normalized.error, normalized.status_code)
  }
}

/**
 * 最多读 1MB 后销毁，只在已读部分匹配；true/false 为命中与否，
 * 字符串为读取中断原因（abort 由请求 signal 传导为流错误，需与"关键字未命中"区分）
 */
function matchKeyword(stream: Readable, keyword: string): Promise<boolean | string> {
  return new Promise((resolve) => {
    // 逐 chunk toString 会在多字节字符的分块边界产生替换字符，跨块关键字必漏判
    const decoder = new StringDecoder('utf8')
    let text = ''
    let bytes = 0
    let settled = false
    const done = (outcome: boolean | string) => {
      if (settled)
        return
      settled = true
      stream.destroy()
      resolve(outcome)
    }
    stream.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      text += decoder.write(chunk)
      if (text.includes(keyword))
        done(true)
      else if (bytes >= UPTIME_HTTP_BODY_LIMIT_BYTES)
        done(false)
    })
    stream.on('end', () => {
      text += decoder.end()
      done(text.includes(keyword))
    })
    stream.on('error', (e: any) => {
      const code = String(e?.code ?? '')
      done(code === 'ABORT_ERR' || code === 'ETIMEDOUT' || e?.name === 'AbortError'
        ? `响应读取超时（${UPTIME_CHECK_TIMEOUT_MS / 1000}s）`
        : truncateError(`响应读取中断：${code || e?.message || '未知错误'}`))
    })
  })
}

function probeTcp(input: UptimeProbeInput, config: UptimeTcpConfig): Promise<UptimeCheckResult> {
  const started = Date.now()
  if (!config.port) {
    return Promise.resolve({
      ok: false,
      latency: 0,
      status_code: 0,
      error: '端口无效',
      started_at: started,
    })
  }
  return new Promise((resolve) => {
    const socket = net.connect({ host: input.target, port: config.port })
    let timer: NodeJS.Timeout
    const settle = (result: Omit<UptimeCheckResult, 'started_at'>) => {
      clearTimeout(timer)
      socket.destroy()
      resolve({ ...result, started_at: started })
    }
    timer = setTimeout(() => {
      settle({
        ok: false,
        latency: Date.now() - started,
        status_code: 0,
        error: `连接超时（${UPTIME_CHECK_TIMEOUT_MS / 1000}s）`,
      })
    }, UPTIME_CHECK_TIMEOUT_MS)
    socket.once('connect', () => {
      settle({
        ok: true,
        latency: Math.max(1, Date.now() - started),
        status_code: 0,
        error: '',
      })
    })
    socket.once('error', (e: any) => {
      const code = String(e?.code ?? '')
      const error = code === 'ECONNREFUSED'
        ? '连接被拒绝'
        : code === 'ENOTFOUND' || code === 'EAI_AGAIN'
          ? '域名解析失败'
          : truncateError(code || e?.message || '连接失败')
      settle({
        ok: false,
        latency: Date.now() - started,
        status_code: 0,
        error,
      })
    })
  })
}

/**
 * 走 shell/utils/ping.sh 调系统 ping：脚本已归一输出，这里只兜底进程级异常
 */
function probePing(input: UptimeProbeInput): Promise<UptimeCheckResult> {
  const started = Date.now()
  const fail = (error: string, at = Date.now()): UptimeCheckResult => ({
    ok: false,
    latency: at - started,
    status_code: 0,
    error: truncateError(error),
    started_at: started,
  })
  return new Promise((resolve) => {
    execFile('bash', [PING_SCRIPT, input.target], { encoding: 'utf8', timeout: UPTIME_CHECK_TIMEOUT_MS }, (error, stdout) => {
      const ended = Date.now()
      if (error && (error.killed || !String(stdout).trim())) {
        if (error.killed)
          resolve(fail(`ICMP 探测超时（${UPTIME_CHECK_TIMEOUT_MS / 1000}s）`, ended))
        else
          resolve(fail(error.message || '探测脚本执行失败', ended))
        return
      }
      let parsed: { ok?: number, avg?: number, error?: string }
      try {
        parsed = JSON.parse(String(stdout).trim())
      }
      catch {
        resolve(fail('探测脚本输出异常', ended))
        return
      }
      if (parsed.ok === 1) {
        resolve({
          ok: true,
          // 亚毫秒 RTT 整型化会归零，兜到 1 避免显示成未测量
          latency: Math.max(1, Math.round(Number(parsed.avg) || 0)),
          status_code: 0,
          error: '',
          started_at: started,
        })
        return
      }
      resolve(fail(parsed.error || 'ICMP 探测失败', ended))
    })
  })
}

/**
 * 探测入口：/test、/run 与调度器共用，任何分支不写库
 */
export async function probeUptime(input: UptimeProbeInput): Promise<UptimeCheckResult> {
  const config = normalizeUptimeConfig(input.type, input.config)
  if (input.type === UptimeType.TCP)
    return probeTcp(input, config as UptimeTcpConfig)
  if (input.type === UptimeType.PING)
    return probePing(input)
  return probeHttp(input, config as UptimeHttpConfig)
}
