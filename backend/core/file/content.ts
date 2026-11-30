import type { FileChannel } from './access'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import nodePath from 'node:path'
import ansiRegex from 'ansi-regex'
import { dateFormat } from '../../utils'
import { APP_DIR_PATH, APP_FILE_NAME, APP_FILE_PATH } from '../type'
import { checkPathAccess, checkPathBoundary } from './access'
import { canRunCodeFileExtList } from './constants'
import { transferFsError } from './fsError'

// 需要自动备份的配置文件（仅限 config 目录下）
const backupConfigFileNames: string[] = [APP_FILE_NAME.CONFIG, APP_FILE_NAME.SYNC, APP_FILE_NAME.BOT]

/**
 * 去除文件内容中携带的命令行 ANSI 转义字符
 */
export function getNeatContent(content: string): string {
  if (!content)
    return content
  try {
    return content.replace(ansiRegex(), '')
  }
  catch {
    return content
  }
}

/**
 * 备份配置文件，并返回旧的文件内容
 */
function bakConfigFile(filePath: string) {
  // 检查 config/bak/ 备份目录是否存在，不存在则创建
  if (!fs.existsSync(APP_DIR_PATH.CONFIG_BAK)) {
    fs.mkdirSync(APP_DIR_PATH.CONFIG_BAK)
  }
  const date = new Date()
  const ext = nodePath.extname(filePath)
  const baseName = nodePath.basename(filePath, ext)
  const bakFilePath = nodePath.join(APP_DIR_PATH.CONFIG_BAK, `${baseName}-${dateFormat('yyyy-MM-dd-hh-mm-ss', date)}${ext}`)
  const oldConfContent = getFile(filePath)
  fs.writeFileSync(bakFilePath, oldConfContent)
  return oldConfContent
}

function isBackupConfigFile(filePath: string): boolean {
  return nodePath.dirname(filePath) === APP_DIR_PATH.CONFIG && backupConfigFileNames.includes(nodePath.basename(filePath))
}

/**
 * 校验主配置文件合法性（检测是否报错）
 */
function checkConfigSave(oldContent: string) {
  if (os.type() === 'Linux') {
    // 判断格式是否正确
    try {
      execSync(`bash ${APP_FILE_PATH.CONFIG} >/dev/null`, { encoding: 'utf8' })
    }
    catch (e: any) {
      fs.writeFileSync(APP_FILE_PATH.CONFIG, oldContent)
      let errorMsg: string | null,
        line: string | null
      try {
        const errorMsgMatch = /(?<=line\s\d*:)([^"]+)/.exec(e.message)
        const lineMatch = /(?<=line\s)\d*/.exec(e.message)
        if (errorMsgMatch && lineMatch) {
          errorMsg = errorMsgMatch[0] ?? ''
          line = lineMatch[0] ?? ''
          if (errorMsg && line) {
            throw new Error(`第 ${line} 行：${errorMsg}`)
          }
        }
      }
      catch (e: any) {
        throw new Error(e.message)
      }
    }
  }
}

/**
 * 保存配置文件（须为备份白名单内的文件）
 */
export function saveNewConf(filePath: string, content: string, isBak: boolean = true) {
  const oldContent = isBak
    ? bakConfigFile(filePath)
    : ''
  try {
    fs.writeFileSync(filePath, content)
  }
  catch (err) {
    transferFsError(err)
  }
  if (isBak && nodePath.basename(filePath) === APP_FILE_NAME.CONFIG) {
    checkConfigSave(oldContent)
  }
}

export function getFile(filePath: string): string {
  if (fs.existsSync(filePath)) {
    try {
      return getNeatContent(fs.readFileSync(filePath, 'utf8'))
    }
    catch (err) {
      transferFsError(err)
    }
  }
  return ''
}

export function getJsonFile(fileKey: string): any {
  return JSON.parse(getFile(fileKey))
}

export function saveFile(filePath: string, content: string, channel: FileChannel = 'panel') {
  checkPathAccess(filePath, channel)
  if (isBackupConfigFile(filePath)) {
    saveNewConf(filePath, content, true)
    return
  }
  // 将换行符强制替换为 LF（Unix）
  if (canRunCodeFileExtList.some(ext => filePath.endsWith(`.${ext}`))) {
    content = content.replace(/\r\n/g, '\n')
  }
  try {
    fs.writeFileSync(filePath, content)
  }
  catch (err) {
    transferFsError(err)
  }
}

/**
 * 创建调试运行临时文件，返回其绝对路径
 */
export function createDebugTempFile(originalFilePath: string, runId: string, content: string): string {
  const resolvedOriginal = nodePath.resolve(originalFilePath)
  const dir = nodePath.dirname(resolvedOriginal)
  const ext = nodePath.extname(resolvedOriginal).slice(1)
  const baseName = nodePath.basename(resolvedOriginal, `.${ext}`)
  const tempFileName = `${baseName.startsWith('.')
    ? baseName
    : `.${baseName}`}_debug_${runId}.${ext}`
  const tempFilePath = nodePath.join(dir, tempFileName)
  checkPathBoundary(tempFilePath)
  try {
    fs.writeFileSync(tempFilePath, content.replace(/\r\n/g, '\n'))
  }
  catch (err) {
    transferFsError(err)
  }
  return tempFilePath
}

/**
 * 清理调试运行产生的临时文件
 */
export function cleanDebugTempFile(tempFilePath: string): void {
  const resolvedPath = nodePath.resolve(tempFilePath)
  try {
    if (fs.existsSync(resolvedPath)) {
      fs.unlinkSync(resolvedPath)
    }
  }
  catch {}
  // 删除部分语言在编译后生成同名无后缀可执行文件
  try {
    const ext = nodePath.extname(resolvedPath).slice(1)
    const binaryPath = resolvedPath.slice(0, -(ext.length + 1))
    if (fs.existsSync(binaryPath)) {
      fs.unlinkSync(binaryPath)
    }
  }
  catch {}
}
