import type { Express } from 'express'
import type {
  UptimeType,
} from '../../core/type/uptime'
import express from 'express'
import { API_STATUS_CODE } from '../../utils/httpUtil'
import { validatePageFixedParams, validateRequestParams } from '../../utils'
import {
  UPTIME_STATUS_BAR_MAX_IDS,
  UPTIME_TYPES,
  UptimeRange,
} from '../../core/type/uptime'
import {
  createMonitor,
  deleteMonitors,
  getChecksPage,
  getIncidentsPage,
  getMonitorDetail,
  getMonitorPage,
  getUptimeStats,
  getUptimeStatusBars,
  probeSubmitted,
  runStoredMonitor,
  setMonitorsEnabled,
  updateMonitor,
  validateMonitorStatusFilter,
} from '../../core/uptime'

const api: Express = express()

function parseRequiredId(raw: unknown): number {
  const id = Number(raw)
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new Error('参数 id 无效（参数值类型错误）')
  return id
}

function parseRange(raw: unknown): UptimeRange {
  const matched = Object.values(UptimeRange).find(item => item === String(raw))
  if (!matched)
    throw new Error('参数 range 无效')
  return matched
}

api.get('/', async (request, response) => {
  try {
    validatePageFixedParams(request)
    const params = validateRequestParams(request, {
      query: {
        keyword: [false, 'string'],
        type: [false, 'string'],
        enabled: [false, 'string'],
        status: [false, 'string'],
      } as const,
    })
    const enabled = params.query.enabled
    if (enabled !== undefined && enabled !== '0' && enabled !== '1')
      throw new Error('参数 enabled 无效')
    const type = params.query.type
    if (type !== undefined && !UPTIME_TYPES.includes(type as UptimeType))
      throw new Error('参数 type 无效')
    const result = await getMonitorPage({
      keyword: params.query.keyword,
      type,
      enabled: enabled === undefined
        ? undefined
        : Number(enabled),
      status: validateMonitorStatusFilter(params.query.status),
      page: String(request.query.page),
      size: String(request.query.size),
    })
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.get('/detail', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      query: {
        id: [true, 'string'],
      } as const,
    })
    const detail = await getMonitorDetail(parseRequiredId(params.query.id))
    if (!detail) {
      response.send(API_STATUS_CODE.fail('监控项不存在'))
      return
    }
    response.send(API_STATUS_CODE.okData(detail))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.get('/statusBar', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      query: {
        ids: [true, 'string'],
      } as const,
    })
    const ids = [
      ...new Set(
        params.query.ids
          .split(',')
          .map(item => Number(item.trim()))
          .filter(id => Number.isSafeInteger(id) && id > 0),
      ),
    ]
    if (ids.length === 0)
      throw new Error('参数 ids 无效')
    if (ids.length > UPTIME_STATUS_BAR_MAX_IDS)
      throw new Error(`参数 ids 数量超出上限（${UPTIME_STATUS_BAR_MAX_IDS}）`)
    const bars = await getUptimeStatusBars(ids)
    response.send(API_STATUS_CODE.okData({ bars }))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.get('/stats', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      query: {
        id: [true, 'string'],
        range: [true, 'string'],
      } as const,
    })
    const result = await getUptimeStats(parseRequiredId(params.query.id), parseRange(params.query.range))
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.post('/', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        name: [true, 'string'],
        type: [true, 'string'],
        target: [true, 'string'],
        config: [false, 'string | object'],
        interval: [true, 'number'],
        fail_threshold: [true, 'number'],
        notify: [false, 'number'],
        alert_channels: [false, 'string | number[]'],
        remark: [false, 'string'],
      } as const,
    }, true)
    const id = await createMonitor(params.body)
    response.send(API_STATUS_CODE.okData({ id }))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.put('/', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        id: [true, 'number | number[]'],
        name: [true, 'string'],
        type: [true, 'string'],
        target: [true, 'string'],
        config: [false, 'string | object'],
        interval: [true, 'number'],
        fail_threshold: [true, 'number'],
        notify: [false, 'number'],
        alert_channels: [false, 'string | number[]'],
        remark: [false, 'string'],
        enabled: [false, 'number'],
      } as const,
    }, true)
    await updateMonitor(params.body)
    response.send(API_STATUS_CODE.ok())
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.delete('/', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        id: [true, 'number | number[]'],
      } as const,
    })
    const count = await deleteMonitors(params.body.id)
    response.send(API_STATUS_CODE.okData({ count }))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.post('/status', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        id: [true, 'number | number[]'],
        enable: [true, 'number'],
      } as const,
    })
    const enable = Number(params.body.enable)
    if (enable !== 0 && enable !== 1)
      throw new Error('参数 enable 无效')
    const count = await setMonitorsEnabled(params.body.id, enable)
    response.send(API_STATUS_CODE.okData({ count }))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.post('/run', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        id: [true, 'number'],
      } as const,
    })
    const result = await runStoredMonitor(params.body.id)
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.post('/test', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        probe: [true, 'object'],
      } as const,
    }, true)
    const result = await probeSubmitted(params.body.probe)
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.get('/incidents', async (request, response) => {
  try {
    validatePageFixedParams(request)
    const params = validateRequestParams(request, {
      query: {
        id: [true, 'string'],
      } as const,
    })
    const result = await getIncidentsPage(parseRequiredId(params.query.id), String(request.query.page), String(request.query.size))
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

api.get('/checks', async (request, response) => {
  try {
    validatePageFixedParams(request)
    const params = validateRequestParams(request, {
      query: {
        id: [true, 'string'],
      } as const,
    })
    const result = await getChecksPage(parseRequiredId(params.query.id), String(request.query.page), String(request.query.size))
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

export { api as API }
