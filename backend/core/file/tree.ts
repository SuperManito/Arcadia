import type { FileChannel } from './access'
import type { FileTree, FileTreeItem, FileTreeParams } from './types'
import fs from 'node:fs'
import { APP_DIR_PATH, APP_DIR_TYPE, APP_ROOT_DIR } from '../type'
import { createEntryFilter, matchesFileTimeRange } from './filter'
import { buildTree, isFolderNode } from './walker'

/**
 * 获取文件树（递归）
 *
 * all/arcadia 类型从根目录开始并排除日志目录；log 类型使用日志模式（仅文件夹与 .log 文件）。
 */
export function getFileTree(type: APP_DIR_TYPE, dirPath: string, params: FileTreeParams, channel: FileChannel = 'panel'): (FileTree | FileTreeItem)[] {
  if (!fs.existsSync(dirPath)) {
    return []
  }
  const { search = '', startTime = '', endTime = '', onlyDir = false } = params
  const isRootType = type === APP_DIR_TYPE.ALL || type === APP_DIR_TYPE.ROOT
  const filter = createEntryFilter({
    channel,
    profile: type === APP_DIR_TYPE.LOG
      ? 'log'
      : 'common',
    excludePaths: isRootType
      ? [APP_DIR_PATH.LOG]
      : [],
  })

  const keep = (item: FileTree | FileTreeItem) => {
    const isFolder = isFolderNode(item)
    if (!isFolder && onlyDir) {
      return false
    }
    if (search !== '' && !item.path.replace(dirPath, '').includes(search)) {
      return false
    }
    // 时间范围按文件名解析，目录不参与
    return isFolder || matchesFileTimeRange(item.name, startTime, endTime)
  }

  return buildTree(isRootType
    ? APP_ROOT_DIR
    : dirPath, { filter, keep }).children
}
