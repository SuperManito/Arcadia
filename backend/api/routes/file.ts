import type { Express, Request as ExpressRequest } from 'express'
import type {
  FileChannel,
  FileTreeParams,
  SearchFileTreeParams,
  SearchLogFileTreeParams,
} from '../../core/file'
import fs from 'node:fs'
import { Buffer } from 'node:buffer'
import nodePath from 'node:path'
import express from 'express'
import multer from 'multer'
import { API_STATUS_CODE } from '../../utils/httpUtil'
import { logger } from '../../utils/logger'
import {
  checkPathAccess,
  checkPathBoundary,
  checkPathMutable,
  fileCreate,
  fileDelete,
  fileDownload,
  fileInfo,
  fileMove,
  fileRename,
  getFile,
  getFileList,
  getFileTree,
  saveFile,
  searchFileTree,
  searchLogFileTree,
} from '../../core/file'
import { APP_DIR_PATH, APP_DIR_TYPE, APP_ROOT_DIR } from '../../core/type'
import { validateRequestParams } from '../../utils'
import { handleOpenApiError } from '../openapi/openApiCore'

const api: Express = express()
const apiOpen: Express = express()

interface Request extends ExpressRequest {
  file?: Express.Multer.File
  files?: Express.Multer.File[]
}

/**
 * 获取文件列表
 */
api.get('/list', (request, response) => {
  try {
    const path = request.query.path as string || APP_ROOT_DIR
    const showCount = request.query.showCount as string || '0'
    checkPathAccess(path)
    const includeCount = showCount === '1'
    response.send(API_STATUS_CODE.okData(getFileList(path, includeCount)))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

apiOpen.get('/v1/list', (request, response) => {
  try {
    const params = validateRequestParams(request, {
      query: {
        path: [false, 'string'],
        showCount: [
          false,
          ['1', '0'],
        ],
      } as const,
    })
    const path = params.query.path || APP_ROOT_DIR
    const { showCount } = params.query
    const includeCount = showCount === '1'
    checkPathAccess(path, 'openapi')
    response.send(API_STATUS_CODE.okData(getFileList(path, includeCount, 'openapi')))
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · File] 获取文件列表')
  }
})

/**
 * 处理文件树接口传参
 */
function handleFileTreeParams(query: Request['query']): FileTreeParams {
  const type = query.type as APP_DIR_TYPE || APP_DIR_TYPE.ALL
  const search = query.search as string || ''
  const startTime = query.startTime as string || ''
  const endTime = query.endTime as string || ''
  const onlyDir = query.onlyDir as string === 'true'
  return {
    type,
    search,
    startTime,
    endTime,
    onlyDir,
  }
}

/**
 * 全局文件搜索（默认）
 */
api.get('/search', (request, response) => {
  try {
    const search = request.query.search as string || ''
    if (!search) {
      response.send(API_STATUS_CODE.okData([]))
      return
    }
    const params: SearchFileTreeParams = { search }
    response.send(API_STATUS_CODE.okData(searchFileTree(params)))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

/**
 * 全局文件搜索（日志目录）
 */
api.get('/search/log', (request, response) => {
  try {
    const search = request.query.search as string || ''
    const startTime = request.query.startTime as string || ''
    const endTime = request.query.endTime as string || ''
    if (!search) {
      response.send(API_STATUS_CODE.okData([]))
      return
    }
    const params: SearchLogFileTreeParams = { search, startTime, endTime }
    response.send(API_STATUS_CODE.okData(searchLogFileTree(params)))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

/**
 * 获取文件树
 */
api.get('/tree', (request, response) => {
  try {
    const params = handleFileTreeParams(request.query)
    response.send(API_STATUS_CODE.okData(getFileTree(APP_DIR_TYPE.ALL, APP_ROOT_DIR, params)))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

/**
 * 获取指定类型的文件树
 */
api.get('/tree/:type', (request, response) => {
  try {
    const type = request.params.type as APP_DIR_TYPE
    const params = handleFileTreeParams(request.query)
    params.type = type
    if (Object.keys(APP_DIR_TYPE).includes(type.toUpperCase()) || type === APP_DIR_TYPE.ALL) {
      response.send(API_STATUS_CODE.okData(getFileTree(type, type === APP_DIR_TYPE.ALL
        ? APP_ROOT_DIR
        : APP_DIR_PATH[type.toUpperCase()], params)))
    }
    else {
      response.send(API_STATUS_CODE.fail('参数错误'))
    }
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

/**
 * 获取文件内容
 */
api.get('/content', (request, response) => {
  try {
    const path = request.query.path as string
    checkPathAccess(path)
    response.send(API_STATUS_CODE.okData(getFile(path)))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

apiOpen.get('/v1/content', (request, response) => {
  try {
    const params = validateRequestParams(request, {
      query: {
        path: [true, 'string'],
      } as const,
    })
    const { path } = params.query
    checkPathAccess(path, 'openapi')
    response.send(API_STATUS_CODE.okData(getFile(path)))
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · File] 获取文件内容')
  }
})

/**
 * 保存文件内容
 */
api.post('/content', (request, response) => {
  try {
    const { path, content } = request.body
    checkPathAccess(path)
    saveFile(path, content)
    response.send(API_STATUS_CODE.ok())
  }
  catch (e: any) {
    logger.error('文件保存失败', e.message || e)
    response.send(API_STATUS_CODE.fail(`保存失败：${e.message}`))
  }
})

apiOpen.post('/v1/content', (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        path: [true, 'string'],
        content: [true, 'string', true],
      } as const,
    })
    const { path, content } = params.body
    checkPathAccess(path, 'openapi')
    saveFile(path, content, 'openapi')
    response.send(API_STATUS_CODE.ok())
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · File] 保存文件内容', '保存失败')
  }
})

/**
 * 查看文件/目录属性（详细信息）
 */
api.get('/info', (request, response) => {
  try {
    const path = request.query.path as string
    checkPathAccess(path)
    response.send(API_STATUS_CODE.okData(fileInfo(path)))
  }
  catch (e: any) {
    response.send(API_STATUS_CODE.fail(e.message || e))
  }
})

apiOpen.get('/v1/info', (request, response) => {
  try {
    const params = validateRequestParams(request, {
      query: {
        path: [true, 'string'],
      } as const,
    })
    const { path } = params.query
    checkPathAccess(path, 'openapi')
    response.send(API_STATUS_CODE.okData(fileInfo(path)))
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · File] 查看文件信息')
  }
})

/**
 * 重命名文件/目录
 */
api.post('/rename', (request, response) => {
  try {
    const { path, name } = request.body
    checkPathAccess(path)
    fileRename(path, name)
    response.send(API_STATUS_CODE.ok())
  }
  catch (e: any) {
    logger.error('文件或目录重命名失败', e.message || e)
    response.send(API_STATUS_CODE.fail(`重命名失败：${e.message || e}`))
  }
})

apiOpen.post('/v1/rename', (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        path: [true, 'string'],
        name: [true, 'string'],
      } as const,
    })
    const { path, name } = params.body
    checkPathAccess(path, 'openapi')
    fileRename(path, name, 'openapi')
    response.send(API_STATUS_CODE.ok())
    logger.info('[OpenAPI · File]', '文件或目录重命名', path, name)
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · File] 文件或目录重命名', '重命名失败')
  }
})

/**
 * 移动文件/目录
 */
api.post('/move', (request, response) => {
  try {
    const { path: oldPath, newPath } = request.body
    checkPathMutable(oldPath)
    checkPathBoundary(newPath)
    fileMove(oldPath, newPath)
    response.send(API_STATUS_CODE.ok())
  }
  catch (e: any) {
    logger.error('文件或目录移动失败', e.message || e)
    response.send(API_STATUS_CODE.fail(`移动失败：${e.message || e}`))
  }
})

apiOpen.post('/v1/move', (request, response) => {
  try {
    const { path: oldPath, newPath } = request.body
    checkPathMutable(oldPath, 'openapi')
    checkPathBoundary(newPath, 'openapi')
    fileMove(oldPath, newPath, 'openapi')
    response.send(API_STATUS_CODE.ok())
    logger.info('[OpenAPI · File]', '文件或目录移动', oldPath, newPath)
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · File] 文件或目录移动', '移动失败')
  }
})

/**
 * 创建文件/目录
 */
api.post('/create', (request, response) => {
  try {
    const { path, name, type } = request.body
    checkPathBoundary(path)
    response.send(API_STATUS_CODE.okData(fileCreate(path, name, type)))
  }
  catch (e: any) {
    logger.error('文件或目录创建失败', e.message || e)
    response.send(API_STATUS_CODE.fail(`创建失败：${e.message || e}`))
  }
})

apiOpen.post('/v1/create', (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        path: [true, 'string'],
        name: [true, 'string'],
        type: [
          true,
          ['folder', 'file'],
        ],
      } as const,
    })
    const { path, name, type } = params.body
    checkPathBoundary(path, 'openapi')
    response.send(API_STATUS_CODE.okData(fileCreate(path, name, type, '', 'openapi')))
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · File] 创建文件或目录', '创建失败')
  }
})

/**
 * 删除文件/目录
 */
api.delete('/delete', (request, response) => {
  try {
    const path = request.body.path
    let files: string[]
    if (Array.isArray(path)) {
      files = path as string[]
    }
    else {
      files = [path as string]
    }
    for (const filePath of files) {
      checkPathMutable(filePath)
    }
    for (const filePath of files) {
      logger.info('删除文件', filePath)
      fileDelete(filePath)
    }
    response.send(API_STATUS_CODE.ok())
  }
  catch (e: any) {
    logger.error('文件或目录删除失败', e.message || e)
    response.send(API_STATUS_CODE.fail(`删除失败：${e.message || e}`))
  }
})

apiOpen.post('/v1/delete', (request, response) => {
  try {
    const params = validateRequestParams(request, {
      body: {
        path: [true, 'string | string[]'],
      } as const,
    })
    const { path } = params.body
    let files: string[]
    if (Array.isArray(path)) {
      files = path
    }
    else {
      files = [path]
    }
    for (const filePath of files) {
      checkPathMutable(filePath, 'openapi')
    }
    for (const filePath of files) {
      logger.info('[OpenAPI · File]', '删除文件', filePath)
      fileDelete(filePath, 'openapi')
    }
    response.send(API_STATUS_CODE.ok())
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · File] 删除文件或目录', '删除失败')
  }
})

/**
 * 下载文件
 */
api.get('/download', (request, response) => {
  try {
    const path = request.query.path as string
    checkPathAccess(path)
    fileDownload(path, response)
  }
  catch (e: any) {
    logger.error('文件或目录下载失败', e.message || e)
    response.send(API_STATUS_CODE.fail(`下载失败：${e.message || e}`))
  }
})

apiOpen.get('/v1/download', (request, response) => {
  try {
    const params = validateRequestParams(request, {
      query: {
        path: [true, 'string'],
      } as const,
    })
    const { path } = params.query
    checkPathAccess(path, 'openapi')
    fileDownload(path, response, 'openapi')
    logger.info('[OpenAPI · File]', '文件或目录下载', path)
  }
  catch (e: any) {
    handleOpenApiError(e, response, '[OpenAPI · File] 文件或目录下载', '下载失败')
  }
})

/**
 * 文件上传（仅支持单文件，不支持目录）
 */
function createUpload(channel: FileChannel) {
  return multer({
    storage: multer.diskStorage({
      destination(req, _file, cb) {
        const savePath = req.query.path as string
        // 规范化路径并验证
        let resolvedPath: string
        try {
          resolvedPath = nodePath.resolve(savePath)
          checkPathBoundary(resolvedPath, channel)
        }
        catch (err) {
          return cb(err as Error, savePath)
        }

        let stat: fs.Stats | null = null
        try {
          stat = fs.statSync(resolvedPath)
        }
        catch (err: any) {
          if (err.code === 'ENOENT') {
            fs.mkdirSync(resolvedPath, { recursive: true })
          }
          else {
            return cb(err as Error, resolvedPath)
          }
        }
        if (stat && !stat.isDirectory()) {
          return cb(new Error('目标路径不是一个目录'), resolvedPath)
        }
        cb(null, resolvedPath)
      },
      filename(req, file, cb) {
        // 解决中文名乱码的问题
        file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8')
        let originalName = file.originalname
        // 检查文件名中的非法字符
        originalName = originalName.replace(/[<>:"/\\|?*]+/g, '_')
        // 目录合法不代表落点合法（如覆盖目录内的受保护文件）
        try {
          checkPathBoundary(nodePath.join(nodePath.resolve(req.query.path as string), originalName), channel)
        }
        catch (err) {
          return cb(err as Error, originalName)
        }
        cb(null, originalName)
      },
    }),
  })
}
const upload = createUpload('panel')
const openApiUpload = createUpload('openapi')
api.post('/upload', upload.single('file'), (request: Request, response) => {
  response.send(
    API_STATUS_CODE.okData({
      fileName: request.file?.originalname || '',
      filePath: request.file?.path || '',
    }),
  )
})
apiOpen.post('/v1/upload', openApiUpload.single('file'), (request: Request, response) => {
  response.send(
    API_STATUS_CODE.okData({
      fileName: request.file?.originalname || '',
      filePath: request.file?.path || '',
    }),
  )
})

// /**
//  * 多文件上传
//  */
// api.post('/upload/multi', upload.array('file'), (request, response) => {
//   const fileList = request.files.map((elem) => {
//     return {
//       fileName: elem.originalname,
//       filePath: elem.path,
//     }
//   })
//   response.send(API_STATUS_CODE.ok(fileList))
// })

export {
  api as API,
  apiOpen as OpenAPI,
}
