import type { Express, Request, Response } from 'express'
import type { Session } from 'better-sse'
import type { RunnerCallbacks } from '../../core/executor'
import type { LiveOptions } from '../../core/dep'
import type { dependencyManageWhereInput } from '../../db'
import express from 'express'
import { createSession } from 'better-sse'
import { API_STATUS_CODE } from '../../utils/httpUtil'
import { randomString, validatePageFixedParams, validateRequestParams } from '../../utils'
import { logger } from '../../utils/logger'
import db from '../../db'
import {
  assertNotProtected,
  DEP_STATUS_VALUES,
  DepStatus,
  ECOSYSTEMS,
  enqueueInstall,
  enqueueUninstall,
  getDepQueuePending,
  syncDeps,
} from '../../core/dep'
import { makeSocketRunCallbacks } from '../../core/executor'
import { SocketEvent } from '../../core/type/socket'
import { socketCommon } from '../../server/socketCommon'
import { handleOpenApiError } from '../openapi/openApiCore'

const api: Express = express()
const apiOpen: Express = express()

type DepOperateAction = 'install' | 'uninstall'

interface OperableDep {
  id: number
  name: string
  ecosystem: string
  status: number
  installed_ver: string
}

async function createDepSseSession(request: Request, response: Response) {
  return createSession(request, response, {
    headers: { 'X-Accel-Buffering': 'no' },
    retry: null,
  })
}

function safePush(session: Session, data: unknown) {
  if (session.isConnected)
    session.push(data)
}

async function prepareLiveDeps(ids: number[], action: DepOperateAction) {
  const items = await db.dependencyManage.$list({
    where: {
      id: { in: ids },
    },
  })
  if (items.length === 0)
    throw new Error('未找到指定依赖')
  const operable = items.filter((item) => {
    return action === 'install'
      ? item.status === DepStatus.NOT_INSTALLED || item.status === DepStatus.FAILED
      : (item.status === DepStatus.INSTALLED || item.status === DepStatus.FAILED) && !!item.installed_ver
  })
  if (operable.length === 0) {
    throw new Error(action === 'install'
      ? '所选依赖均无需安装'
      : '所选依赖均无需卸载')
  }
  for (const item of operable)
    assertNotProtected(item.ecosystem, item.name)
  return operable
}

async function enqueueDeps(deps: OperableDep[], action: DepOperateAction, live?: LiveOptions) {
  const pending = getDepQueuePending()
  const runningStatus = action === 'install'
    ? DepStatus.INSTALLING
    : DepStatus.UNINSTALLING
  const queuedStatus = action === 'install'
    ? DepStatus.INSTALL_QUEUED
    : DepStatus.UNINSTALL_QUEUED
  const running: OperableDep[] = []
  const queued: OperableDep[] = []
  for (const [index, dep] of deps.entries()) {
    if (pending + index === 0)
      running.push(dep)
    else
      queued.push(dep)
  }

  const groups = [
    [runningStatus, running],
    [queuedStatus, queued],
  ] as const
  for (const [status, items] of groups) {
    if (items.length === 0)
      continue
    await db.dependencyManage.updateMany({
      where: {
        id: {
          in: items.map(item => item.id),
        },
      },
      data: { status },
    })
  }
  for (const [status, items] of groups) {
    for (const item of items)
      socketCommon.emit(SocketEvent.DEP_OPERATE, { id: item.id, status })
  }

  if (live && pending > 0)
    live.callbacks.onStdout(live.runId, `[队列] 前面还有 ${pending} 个任务，等待中\n`)
  const tasks = deps.map(item => ({ id: item.id, name: item.name, ecosystem: item.ecosystem }))
  if (action === 'install')
    enqueueInstall(tasks, live)
  else
    enqueueUninstall(tasks, live)
}

function makeDelayedRunCallbacks(callbacks: RunnerCallbacks): RunnerCallbacks {
  let ready = false
  const pending: Array<() => void> = []
  const schedule = (callback: () => void) => {
    if (ready)
      callback()
    else
      pending.push(callback)
  }
  // RunCmd 收到响应后需要约 500ms 建立监听，先缓冲实时日志避免漏掉启动输出。
  setTimeout(() => {
    ready = true
    for (const callback of pending)
      callback()
    pending.length = 0
  }, 500)
  return {
    onStdout: (runId, data) => schedule(() => callbacks.onStdout(runId, data)),
    onStderr: (runId, data) => schedule(() => callbacks.onStderr(runId, data)),
    onError: (runId, error) => schedule(() => callbacks.onError(runId, error)),
    onExit: (runId, exitCode) => schedule(() => callbacks.onExit(runId, exitCode)),
  }
}

/**
 * 状态过滤：逗号分隔多值，非法取值抛错而非静默返回空集
 */
function applyDepStatusFilter(and: dependencyManageWhereInput[], status: string) {
  const values = status.split(',').map(s => s.trim()).filter(Boolean).map(Number)
  if (values.some(v => !(DEP_STATUS_VALUES as readonly number[]).includes(v))) {
    throw new Error('参数 status 无效（参数值类型错误）')
  }
  if (values.length === 1) {
    and.push({
      status: { equals: values[0] },
    })
  }
  else if (values.length > 1) {
    and.push({
      status: { in: values },
    })
  }
}

/**
 * 获取依赖列表（分页）
 */
api.get('/', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      query: {
        search: [false, 'string', true],
        ecosystem: [false, 'string', true],
        status: [false, 'string', true],
      } as const,
    })
    const { search, ecosystem, status } = params.query
    const where: dependencyManageWhereInput = {}
    const and: dependencyManageWhereInput[] = []
    // 生态过滤
    if (ecosystem) {
      and.push({
        ecosystem: { equals: ecosystem },
      })
    }
    // 状态过滤
    if (status) {
      applyDepStatusFilter(and, status)
    }
    // 搜索过滤（名称 / 备注）
    if (search) {
      and.push({
        OR: [
          {
            name: { contains: search },
          },
          {
            remark: { contains: search },
          },
        ],
      })
    }
    if (and.length > 0) {
      where.AND = and
    }
    // 排序
    const orderByField = request.query.orderBy as string | undefined
    let desc = true
    if (request.query.order === '0')
      desc = false
    const result = await db.dependencyManage.$page({
      where,
      orderBy: orderByField
        ? {
            [orderByField]: desc ? 'desc' : 'asc',
          }
        : { id: 'desc' },
      page: String(request.query.page),
      size: String(request.query.size),
    })
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

apiOpen.get('/v1/page', async (request, response) => {
  try {
    // 传参校验
    validatePageFixedParams(request, [
      'name',
      'ecosystem',
      'status',
      'installed_ver',
      'create_time',
      'update_time',
    ])
    const params = validateRequestParams(request, {
      query: {
        search: [false, 'string', true],
        ecosystem: [false, ECOSYSTEMS],
        status: [false, 'string', true],
      } as const,
    }, true)
    const { search, ecosystem, status } = params.query
    const where: dependencyManageWhereInput = {}
    const and: dependencyManageWhereInput[] = []
    // 生态过滤
    if (ecosystem) {
      and.push({
        ecosystem: { equals: ecosystem },
      })
    }
    // 状态过滤
    if (status) {
      applyDepStatusFilter(and, status)
    }
    // 搜索过滤（名称 / 备注）
    if (search) {
      and.push({
        OR: [
          {
            name: { contains: search },
          },
          {
            remark: { contains: search },
          },
        ],
      })
    }
    if (and.length > 0) {
      where.AND = and
    }
    // 排序
    const orderByField = request.query.orderBy as string | undefined
    let desc = true
    if (request.query.order === '0')
      desc = false
    const result = await db.dependencyManage.$page({
      where,
      orderBy: orderByField
        ? {
            [orderByField]: desc ? 'desc' : 'asc',
          }
        : { id: 'desc' },
      page: String(request.query.page),
      size: String(request.query.size),
    })
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · Dependency] 获取依赖列表')
  }
})

/**
 * 新增依赖记录
 */
api.post('/', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        name: [true, 'string | string[]'],
        ecosystem: [true, ECOSYSTEMS],
        remark: [false, 'string'],
      } as const,
    })
    const { name, ecosystem, remark } = params.body
    const names = Array.isArray(name)
      ? name
      : [name]
    const cleanRemark = remark?.trim() ?? ''

    // 逐项校验并去重
    const formatData: Array<{ name: string, ecosystem: string, remark: string, status: number }> = []
    const seen = new Set<string>()
    for (const rawName of names) {
      const cleanName = rawName.trim()
      if (!cleanName)
        throw new Error('名称不能为空')
      const key = `${ecosystem}:${cleanName}`
      if (seen.has(key))
        continue
      seen.add(key)
      assertNotProtected(ecosystem, cleanName, '添加')
      const exists = await db.dependencyManage.findFirst({
        where: { name: cleanName, ecosystem },
      })
      if (exists)
        throw new Error(`${cleanName} 依赖已存在`)
      formatData.push({
        name: cleanName,
        ecosystem,
        remark: cleanRemark,
        status: DepStatus.NOT_INSTALLED,
      })
    }

    const result = await db.dependencyManage.$create(formatData)
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

apiOpen.post('/v1/create', async (request, response) => {
  try {
    // 传参校验
    const params = validateRequestParams(request, {
      body: {
        name: [true, 'string | string[]'],
        ecosystem: [true, ECOSYSTEMS],
        remark: [false, 'string'],
      } as const,
    }, true)
    const { name, ecosystem, remark } = params.body
    const names = Array.isArray(name)
      ? name
      : [name]
    const cleanRemark = remark?.trim() ?? ''
    // 逐项校验并去重
    const formatData: Array<{ name: string, ecosystem: string, remark: string, status: number }> = []
    const seen = new Set<string>()
    for (const rawName of names) {
      const cleanName = rawName.trim()
      if (!cleanName)
        throw new Error('名称不能为空')
      const key = `${ecosystem}:${cleanName}`
      if (seen.has(key))
        continue
      seen.add(key)
      assertNotProtected(ecosystem, cleanName, '添加')
      const exists = await db.dependencyManage.findFirst({
        where: { name: cleanName, ecosystem },
      })
      if (exists)
        throw new Error(`${cleanName} 依赖已存在`)
      formatData.push({
        name: cleanName,
        ecosystem,
        remark: cleanRemark,
        status: DepStatus.NOT_INSTALLED,
      })
    }
    const result = await db.dependencyManage.$create(formatData)
    response.send(API_STATUS_CODE.okData(result))
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · Dependency] 创建依赖')
  }
})

/**
 * 删除依赖记录，安装中 / 卸载中状态不允许删除
 */
api.delete('/', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        id: [true, 'number | number[]'],
      } as const,
    })
    const { id } = params.body
    const ids = Array.isArray(id)
      ? id
      : [id]
    if (ids.some(v => v <= 0))
      throw new Error('参数 id 无效（参数值类型错误）')

    const items = await db.dependencyManage.$list({
      where: {
        id: { in: ids },
      },
    })
    if (items.length === 0)
      throw new Error('未找到指定依赖')
    for (const item of items) {
      if (item.status === DepStatus.INSTALLING
        || item.status === DepStatus.UNINSTALLING
        || item.status === DepStatus.INSTALL_QUEUED
        || item.status === DepStatus.UNINSTALL_QUEUED) {
        throw new Error(`依赖 ${item.name} 正在操作中，请稍后再试`)
      }
    }
    await db.dependencyManage.$deleteById(ids)
    response.send(API_STATUS_CODE.ok())
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

apiOpen.post('/v1/delete', async (request, response) => {
  try {
    // 传参校验
    const params = validateRequestParams(request, {
      body: {
        id: [true, 'number | number[]'],
      } as const,
    }, true)
    const { id } = params.body
    const ids = Array.isArray(id)
      ? id
      : [id]
    if (ids.some(v => v <= 0))
      throw new Error('参数 id 无效（参数值类型错误）')
    const items = await db.dependencyManage.$list({
      where: {
        id: { in: ids },
      },
    })
    if (items.length === 0)
      throw new Error('未找到指定依赖')
    for (const item of items) {
      if (item.status === DepStatus.INSTALLING
        || item.status === DepStatus.UNINSTALLING
        || item.status === DepStatus.INSTALL_QUEUED
        || item.status === DepStatus.UNINSTALL_QUEUED) {
        throw new Error(`依赖 ${item.name} 正在操作中，请稍后再试`)
      }
    }
    await db.dependencyManage.$deleteById(ids)
    response.send(API_STATUS_CODE.ok())
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · Dependency] 删除依赖')
  }
})

/**
 * 安装 / 卸载 / 同步状态
 */
api.post('/operate', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        action: [
          true,
          ['install', 'uninstall', 'sync'],
        ],
        ids: [false, 'number[]'],
      } as const,
    })
    const { action, ids } = params.body
    // sync 同步已安装版本
    if (action === 'sync') {
      const result = await syncDeps()
      response.send(API_STATUS_CODE.okData(result))
      return
    }

    if (!ids || ids.length === 0)
      throw new Error('ids 不能为空')
    const items = await db.dependencyManage.$list({
      where: {
        id: { in: ids },
      },
    })
    if (items.length === 0)
      throw new Error('未找到指定依赖')

    // 仅未安装 / 失败的依赖可安装
    if (action === 'install') {
      const toInstall = items.filter(
        v => v.status === DepStatus.NOT_INSTALLED || v.status === DepStatus.FAILED,
      )
      if (toInstall.length === 0)
        throw new Error('所选依赖均无需安装')
      for (const v of toInstall)
        assertNotProtected(v.ecosystem, v.name)
      await enqueueDeps(toInstall, 'install')
      response.send(API_STATUS_CODE.okData({ total: toInstall.length }))
      return
    }
    // 仅已安装 / 失败且有已安装版本的依赖可卸载
    if (action === 'uninstall') {
      const toUninstall = items.filter(v => (v.status === DepStatus.INSTALLED || v.status === DepStatus.FAILED) && !!v.installed_ver)
      if (toUninstall.length === 0)
        throw new Error('所选依赖均无需卸载')
      for (const v of toUninstall)
        assertNotProtected(v.ecosystem, v.name)
      await enqueueDeps(toUninstall, 'uninstall')
      response.send(API_STATUS_CODE.okData({ total: toUninstall.length }))
    }
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

apiOpen.post('/v1/operate', async (request, response) => {
  try {
    // 传参校验
    const params = validateRequestParams(request, {
      body: {
        action: [
          true,
          ['install', 'uninstall', 'sync'],
        ],
        ids: [false, 'number[]'],
      } as const,
    }, true)
    const { action, ids } = params.body
    // sync 同步已安装版本
    if (action === 'sync') {
      const result = await syncDeps()
      response.send(API_STATUS_CODE.okData(result))
      return
    }

    if (!ids || ids.length === 0)
      throw new Error('ids 不能为空')
    const items = await db.dependencyManage.$list({
      where: {
        id: { in: ids },
      },
    })
    if (items.length === 0)
      throw new Error('未找到指定依赖')

    // 仅未安装 / 失败的依赖可安装，逐项严格校验
    if (action === 'install') {
      for (const v of items) {
        if (v.status !== DepStatus.NOT_INSTALLED && v.status !== DepStatus.FAILED)
          throw new Error(`依赖 ${v.name} 当前状态不允许安装`)
        assertNotProtected(v.ecosystem, v.name)
      }
      await enqueueDeps(items, 'install')
      response.send(API_STATUS_CODE.okData({ total: items.length }))
      return
    }
    // 仅已安装 / 失败且有已安装版本的依赖可卸载，逐项严格校验
    if (action === 'uninstall') {
      for (const v of items) {
        const canUninstall = (v.status === DepStatus.INSTALLED || v.status === DepStatus.FAILED) && !!v.installed_ver
        if (!canUninstall)
          throw new Error(`依赖 ${v.name} 当前状态不允许卸载`)
        assertNotProtected(v.ecosystem, v.name)
      }
      await enqueueDeps(items, 'uninstall')
      response.send(API_STATUS_CODE.okData({ total: items.length }))
    }
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · Dependency] 依赖操作')
  }
})

api.post('/operate/live', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        action: [
          true,
          ['install', 'uninstall'],
        ],
        ids: [true, 'number[]'],
      } as const,
    })
    const { action, ids } = params.body
    if (ids.length === 0)
      throw new Error('ids 不能为空')
    const deps = await prepareLiveDeps(ids, action)
    const runId = randomString(16)
    await enqueueDeps(deps, action, {
      runId,
      callbacks: makeDelayedRunCallbacks(makeSocketRunCallbacks()),
    })
    response.send(API_STATUS_CODE.okData(runId))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

apiOpen.post('/v1/operate/live', async (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        action: [
          true,
          ['install', 'uninstall'],
        ],
        ids: [true, 'number[]'],
      } as const,
    }, true)
    const { action, ids } = params.body
    if (ids.length === 0)
      throw new Error('ids 不能为空')
    const deps = await prepareLiveDeps(ids, action)
    const runId = randomString(16)
    await enqueueDeps(deps, action, {
      runId,
      callbacks: makeDelayedRunCallbacks(makeSocketRunCallbacks()),
    })
    response.send(API_STATUS_CODE.okData(runId))
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · Dependency] 依赖操作（实时日志）')
  }
})

apiOpen.post('/v1/operate/live/stream', async (request, response) => {
  let session: Session | undefined
  try {
    const params = validateRequestParams(request, {
      body: {
        action: [
          true,
          ['install', 'uninstall'],
        ],
        ids: [true, 'number[]'],
      } as const,
    }, true)
    const { action, ids } = params.body
    if (ids.length === 0)
      throw new Error('ids 不能为空')
    const deps = await prepareLiveDeps(ids, action)
    const sseSession = await createDepSseSession(request, response)
    session = sseSession
    let ended = false
    const finish = (data: unknown) => {
      if (ended)
        return
      ended = true
      safePush(sseSession, data)
      response.end()
    }
    const callbacks: RunnerCallbacks = {
      onStdout: (_runId, log) => safePush(sseSession, { type: 'log', stream: 'stdout', log }),
      onStderr: (_runId, log) => safePush(sseSession, { type: 'log', stream: 'stderr', log }),
      onError: (_runId, error) => finish({ type: 'error', log: error.message }),
      onExit: () => finish({ type: 'exit' }),
    }
    const runId = randomString(16)
    await enqueueDeps(deps, action, { runId, callbacks })
  }
  catch (e: any) {
    if (session) {
      logger.error('[OpenAPI · Dependency] 依赖操作（流式）', e)
      safePush(session, { type: 'error', log: e?.message || '执行失败' })
      response.end()
    }
    else {
      handleOpenApiError(e, response, '[OpenAPI · Dependency] 依赖操作（流式）')
    }
  }
})

/**
 * 查询依赖的最近错误日志
 */
api.get('/error', async (request, response) => {
  try {
    validateRequestParams(request, {
      query: {
        id: [true, 'string'],
      } as const,
    })
    const idStr = request.query.id as string
    if (!/^\d+$/.test(idStr) || Number.parseInt(idStr) <= 0)
      throw new Error('参数 id 无效（参数值类型错误）')
    const id = Number.parseInt(idStr)
    const item = await db.dependencyManage.$getById(id)
    if (!item)
      throw new Error('依赖不存在')
    response.send(API_STATUS_CODE.okData({ id: item.id, last_error: item.last_error }))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

apiOpen.get('/v1/error', async (request, response) => {
  try {
    // 传参校验
    const params = validateRequestParams(request, {
      query: {
        id: [true, 'string'],
      } as const,
    })
    const { id } = params.query
    if (!/^\d+$/.test(id) || Number.parseInt(id) <= 0)
      throw new Error('参数 id 无效（参数值类型错误）')
    const record = await db.dependencyManage.$getById(Number.parseInt(id))
    if (!record)
      throw new Error('依赖不存在')
    response.send(API_STATUS_CODE.okData({ id: record.id, last_error: record.last_error }))
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · Dependency] 查询依赖错误日志')
  }
})

/**
 * 查询依赖（OpenAPI）
 */
apiOpen.get('/v1/query', async (request, response) => {
  try {
    // 传参校验
    const params = validateRequestParams(request, {
      query: {
        id: [true, 'string'],
      } as const,
    })
    const { id } = params.query
    if (!/^\d+$/.test(id) || Number.parseInt(id) <= 0)
      throw new Error('参数 id 无效（参数值类型错误）')
    const record = await db.dependencyManage.$getById(Number.parseInt(id))
    if (!record)
      throw new Error('依赖不存在')
    response.send(API_STATUS_CODE.okData(record))
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · Dependency] 查询依赖')
  }
})

export {
  api as API,
  apiOpen as OpenAPI,
}
