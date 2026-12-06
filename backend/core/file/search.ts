import type { FileChannel } from './access'
import type { FileTree, FileTreeItem, SearchFileTreeParams, SearchLogFileTreeParams } from './types'
import fs from 'node:fs'
import { APP_DIR_PATH, APP_ROOT_DIR } from '../type'
import { createEntryFilter, matchesFileTimeRange } from './filter'
import { buildTree, isFolderNode } from './walker'

// 名称包含关键字（区分大小写）；目录名称匹配或含匹配后代时保留
function matchesKeyword(item: FileTree | FileTreeItem, search: string): boolean {
  return isFolderNode(item)
    ? item.title.includes(search) || item.children.length > 0
    : item.name.includes(search)
}

/**
 * 全局文件搜索
 *
 * 搜索范围不含日志与系统目录，这些目录由各自的业务入口处理。
 */
export function searchFileTree({ search }: SearchFileTreeParams, channel: FileChannel = 'panel'): (FileTree | FileTreeItem)[] {
  if (!search || !fs.existsSync(APP_ROOT_DIR)) {
    return []
  }
  const filter = createEntryFilter({
    channel,
    excludePaths: [
      APP_DIR_PATH.LOG,
      APP_DIR_PATH.SRC,
      APP_DIR_PATH.SHELL,
      APP_DIR_PATH.CONFIG,
      APP_DIR_PATH.SAMPLE,
    ],
  })
  return buildTree(APP_ROOT_DIR, {
    filter,
    keep: item => matchesKeyword(item, search),
  }).children
}

/**
 * 全局文件搜索（日志目录）：仅文件夹与 .log 文件，可按文件名时间过滤。
 */
export function searchLogFileTree({ search, startTime = '', endTime = '' }: SearchLogFileTreeParams, channel: FileChannel = 'panel'): (FileTree | FileTreeItem)[] {
  if (!search || !fs.existsSync(APP_DIR_PATH.LOG)) {
    return []
  }
  const filter = createEntryFilter({ channel, profile: 'log' })
  return buildTree(APP_DIR_PATH.LOG, {
    filter,
    keep: item => matchesKeyword(item, search)
      && (isFolderNode(item) || matchesFileTimeRange(item.name, startTime, endTime)),
  }).children
}
