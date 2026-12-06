import type { Response } from 'express'
import type { FileChannel } from './access'
import fs from 'node:fs'
import nodePath from 'node:path'
import { ZipArchive } from 'archiver'
import { getFsErrorMessage } from '../../utils/errorUtil'
import { API_STATUS_CODE } from '../../utils/httpUtil'
import { logger } from '../../utils/logger'
import { APP_DIR_PATH, APP_FILE_TYPES } from '../type'
// import { isProtectedPath, isProtectedTarget } from './access'
import { checkPathAccess, checkPathBoundary, checkPathMutable } from './access'
import { dependencyRegExp, excludeRegExp } from './constants'
import { transferFsError } from './fsError'

interface FileInfo {
  type: APP_FILE_TYPES // 文件类型
  name: string // 名称
  parent_path: string // 存储位置路径
  mode: string // 权限（3位数字）
  size: number // 大小（单位字节）
  display_size: string // 格式化大小（带单位）
  modified_time: Date // 内容最后一次被修改的时间
  accessed_time: Date // 最后一次被访问的时间
  created_time: Date // 创建时间
  changed_time: Date // 属性（如权限或链接）最后一次被更改的时间
}

/**
 * 初始化文件系统
 */
export function initAppFileSystem() {
  if (!fs.existsSync(APP_DIR_PATH.SCRIPTS)) {
    fs.mkdirSync(APP_DIR_PATH.SCRIPTS)
  }
  if (!fs.existsSync(APP_DIR_PATH.REPO)) {
    fs.mkdirSync(APP_DIR_PATH.REPO)
  }
  if (!fs.existsSync(APP_DIR_PATH.RAW)) {
    fs.mkdirSync(APP_DIR_PATH.RAW)
  }
}

export function fileRename(filePath: string, name: string, channel: FileChannel = 'panel') {
  // 防止文件名包含路径遍历字符
  if (name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error('非法操作（文件名不能包含路径分隔符或相对路径）')
  }
  checkPathMutable(filePath, channel)
  const newPath = nodePath.join(nodePath.dirname(nodePath.resolve(filePath)), name)
  checkPathBoundary(newPath, channel)
  try {
    fs.renameSync(filePath, newPath)
  }
  catch (err) {
    transferFsError(err)
  }
}

function clearDirectory(folderPath: string) {
  const files = fs.readdirSync(folderPath)
  files.forEach((file) => {
    const filePath = `${folderPath}/${file}`
    // lstat 不跟随符号链接，避免递归清空链接指向的目录
    const stats = fs.lstatSync(filePath)
    if (stats.isDirectory()) {
      clearDirectory(filePath)
      fs.rmdirSync(filePath)
    }
    else {
      fs.unlinkSync(filePath)
    }
  })
}

export function fileDelete(filePath: string, channel: FileChannel = 'panel') {
  checkPathMutable(filePath, channel)
  let file: fs.Stats
  try {
    file = fs.lstatSync(filePath)
  }
  catch (err) {
    transferFsError(err)
  }
  if (file.isDirectory()) {
    clearDirectory(filePath)
    try {
      fs.rmdirSync(filePath)
    }
    catch (err) {
      transferFsError(err)
    }
    return
  }
  try {
    fs.unlinkSync(filePath)
  }
  catch (err) {
    transferFsError(err)
  }
}

export function fileMove(filePath: string, newPath: string, channel: FileChannel = 'panel') {
  checkPathMutable(filePath, channel)
  checkPathBoundary(newPath, channel)
  const resolvedNewPath = nodePath.resolve(newPath)
  try {
    fs.renameSync(filePath, resolvedNewPath)
  }
  catch (err) {
    transferFsError(err)
  }
}

/**
 * 文件下载，目录以 zip 形式返回，压缩时跳过被过滤规则排除的条目。
 *
 * 暂不排除受保护条目：完整的备份还原功能上线前，用户只能靠下载目录备份 config 数据，待还原功能就绪后重新设计。
 */
export function fileDownload(fileOrFolderPath: string, response: Response, channel: FileChannel = 'panel') {
  fileOrFolderPath = nodePath.resolve(fileOrFolderPath)
  checkPathAccess(fileOrFolderPath, channel)
  let file: fs.Stats
  try {
    file = fs.statSync(fileOrFolderPath)
  }
  catch (err) {
    transferFsError(err)
  }
  const fileName = nodePath.basename(fileOrFolderPath)
  if (file.isDirectory()) {
    const archive = new ZipArchive({})
    archive.on('error', (err) => {
      logger.error(`压缩归档出错: ${err?.message ?? err}`)
      if (!response.headersSent) {
        response.send(API_STATUS_CODE.fail(getFsErrorMessage(err)))
      }
      else {
        response.end()
      }
    })
    response.attachment(`${fileName}.zip`)
    archive.pipe(response)
    archive.directory(fileOrFolderPath, fileName, (entry) => {
      if (excludeRegExp.test(entry.name) || dependencyRegExp.test(entry.name)) {
        return false
      }
      // const entryPath = nodePath.join(fileOrFolderPath, entry.name)
      // // 仅符号链接需要解析真实路径，避免为每个条目增加系统调用
      // const isProtected = entry.stats?.isSymbolicLink()
      //   ? isProtectedTarget(entryPath, channel)
      //   : isProtectedPath(entryPath, channel)
      // return isProtected
      //   ? false
      //   : entry
      return entry
    })
    archive.finalize().catch((err: Error) => {
      logger.error(`压缩归档完成失败: ${err?.message ?? err}`)
      if (!response.headersSent) {
        response.send(API_STATUS_CODE.fail(getFsErrorMessage(err)))
      }
      else {
        response.end()
      }
    })
  }
  else {
    response.attachment(fileName)
    fs.createReadStream(fileOrFolderPath)
      .on('error', (err) => {
        logger.error(`文件读取出错: ${err?.message ?? err}`)
        if (!response.headersSent) {
          response.send(API_STATUS_CODE.fail(getFsErrorMessage(err)))
        }
        else {
          response.end()
        }
      })
      .pipe(response)
  }
}

/**
 * 文件创建
 *
 * type 为 folder 时创建目录，否则创建文件；fileName 可能携带 ../，需对最终路径再次校验。
 */
export function fileCreate(fileDir: string, fileName: string, type: string, content: string = '', channel: FileChannel = 'panel') {
  const filePath = nodePath.join(fileDir, fileName)
  checkPathBoundary(fileDir, channel)
  checkPathBoundary(filePath, channel)
  try {
    if (!fs.existsSync(fileDir)) {
      fs.mkdirSync(fileDir)
    }
  }
  catch (err) {
    transferFsError(err)
  }
  if (fs.existsSync(filePath)) {
    throw new Error(`${fileDir}目录下已经含有${fileName}该文件（夹）`)
  }
  try {
    if (type === APP_FILE_TYPES.FOLDER) {
      fs.mkdirSync(filePath)
    }
    else {
      fs.writeFileSync(filePath, content)
    }
  }
  catch (err) {
    transferFsError(err)
  }
  return filePath
}

export function fileInfo(filePath: string): FileInfo {
  let stat: fs.Stats
  try {
    stat = fs.statSync(filePath)
  }
  catch (err) {
    transferFsError(err)
  }
  const size = !stat.isDirectory()
    ? stat.size
    : getDirectorySize(filePath)
  return {
    type: stat.isDirectory()
      ? APP_FILE_TYPES.FOLDER
      : APP_FILE_TYPES.FILE,
    name: nodePath.basename(filePath),
    parent_path: nodePath.join(filePath, '../').slice(0, -1),
    mode: (stat.mode & 0o777).toString(8),
    size,
    display_size: formatFileSize(size),
    modified_time: stat.mtime,
    accessed_time: stat.atime,
    created_time: stat.birthtime,
    changed_time: stat.ctime,
  }
}

function formatFileSize(size: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024
    i++
  }
  return `${size.toFixed(2)} ${units[i]}`
}

function getDirectorySize(dirPath: string): number {
  let totalSize = 0
  const files = fs.readdirSync(dirPath)
  files.forEach((file) => {
    const filePath = nodePath.join(dirPath, file)
    const stats = fs.statSync(filePath)
    if (stats.isDirectory()) {
      totalSize += getDirectorySize(filePath)
    }
    else {
      totalSize += stats.size
    }
  })
  return totalSize
}
