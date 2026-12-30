import type { Express } from 'express'
import express from 'express'
import { getMetricsSnapshot } from '../../core/metrics'
import { API_STATUS_CODE } from '../../utils/httpUtil'

export const systemApi: Express = express()

/**
 * 健康检测
 */
systemApi.get('/health', async (_request, response) => {
  response.send(API_STATUS_CODE.okData(true))
})

/**
 * 系统资源指标滚动窗口
 */
systemApi.get('/metrics', (_request, response) => {
  response.send(API_STATUS_CODE.okData(getMetricsSnapshot()))
})
