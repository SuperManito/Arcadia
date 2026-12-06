import fs from 'node:fs'
import nodePath from 'node:path'
import { APP_FILE_PATH, APP_ROOT_DIR } from '../type'

export type FileChannel = 'panel' | 'openapi'

// 新增渠道时此处必须补齐对应的受保护路径
const protectedPathsByChannel: Record<FileChannel, string[]> = {
  panel: [APP_FILE_PATH.DB],
  openapi: [APP_FILE_PATH.DB, APP_FILE_PATH.ENV],
}

export function getProtectedPaths(channel: FileChannel): string[] {
  return protectedPathsByChannel[channel]
}

// 仅比对路径字符串，不触发文件系统调用，适合在遍历中逐条使用
export function isProtectedPath(resolvedPath: string, channel: FileChannel = 'panel'): boolean {
  return protectedPathsByChannel[channel].includes(resolvedPath)
}

function isSameOrInside(targetPath: string, parentPath: string): boolean {
  return targetPath === parentPath || targetPath.startsWith(parentPath + nodePath.sep)
}

// 路径不存在时回退到最近的已存在祖先目录再拼接剩余部分
function resolveRealPath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath)
  }
  catch {
    const parentPath = nodePath.dirname(targetPath)
    return parentPath === targetPath
      ? targetPath
      : nodePath.join(resolveRealPath(parentPath), nodePath.basename(targetPath))
  }
}

function getProtectedRealPaths(channel: FileChannel): string[] {
  const paths = protectedPathsByChannel[channel]
  return [
    ...paths,
    ...paths.map(resolveRealPath),
  ]
}

/**
 * 在 isProtectedPath 基础上解析符号链接，防止通过链接指向受保护文件绕过。
 */
export function isProtectedTarget(resolvedPath: string, channel: FileChannel = 'panel'): boolean {
  if (isProtectedPath(resolvedPath, channel)) {
    return true
  }
  const realPath = resolveRealPath(resolvedPath)
  return getProtectedRealPaths(channel).includes(realPath)
}

// 不跟随末级符号链接：重命名、移动、删除链接本身不会影响其指向的目标
function containsProtectedTarget(resolvedPath: string, channel: FileChannel): boolean {
  const protectedList = getProtectedRealPaths(channel)
  const targets = [
    resolvedPath,
    nodePath.join(resolveRealPath(nodePath.dirname(resolvedPath)), nodePath.basename(resolvedPath)),
  ]
  return targets.some(target => protectedList.some(item => isSameOrInside(item, target)))
}

export function checkPathBoundary(checkPath: string, channel: FileChannel = 'panel') {
  const resolvedPath = nodePath.resolve(checkPath)
  if (!isSameOrInside(resolvedPath, nodePath.resolve(APP_ROOT_DIR))) {
    throw new Error('非法操作（路径超出允许范围）')
  }
  if (isProtectedTarget(resolvedPath, channel)) {
    throw new Error('非法操作（禁止访问受保护的文件）')
  }
}

export function checkPathAccess(checkPath: string, channel: FileChannel = 'panel') {
  checkPathBoundary(checkPath, channel)
  if (!fs.existsSync(nodePath.resolve(checkPath))) {
    throw new Error('文件（夹）不存在')
  }
}

/**
 * 重命名、移动、删除的源路径检查：目录内含受保护文件时同样拒绝，否则整体搬走或删除即可绕过保护。
 */
export function checkPathMutable(checkPath: string, channel: FileChannel = 'panel') {
  checkPathBoundary(checkPath, channel)
  const resolvedPath = nodePath.resolve(checkPath)
  try {
    fs.lstatSync(resolvedPath)
  }
  catch {
    throw new Error('文件（夹）不存在')
  }
  if (containsProtectedTarget(resolvedPath, channel)) {
    throw new Error('非法操作（目录中包含受保护的文件）')
  }
}
