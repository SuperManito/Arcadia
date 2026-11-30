import type fs from 'node:fs'
import type { FileChannel } from './access'
import type { FileListItem } from './types'
import nodePath from 'node:path'
import { parseFileNameDate } from '../../utils'
import { APP_FILE_TYPES } from '../type'
import { getProtectedPaths } from './access'
import { defaultHiddenPaths, dependencyRegExp, excludeRegExp } from './constants'

export type FileViewProfile = 'common' | 'log'

type Sortable = Pick<FileListItem, 'type' | 'updated_at'>

export interface EntryFilterOptions {
  channel?: FileChannel
  profile?: FileViewProfile
  showDependencies?: boolean
  // 遍历范围之外的目录，属于业务范围划定而非过滤规则
  excludePaths?: string[]
}

export interface EntryFilter {
  // stat 之前的检查，只依赖名称和路径
  matchName: (name: string, resolvedPath: string) => boolean
  matchStats: (name: string, stats: fs.Stats) => boolean
  compare: (a: Sortable, b: Sortable) => number
}

const typeOrder = { [APP_FILE_TYPES.FOLDER]: 0, [APP_FILE_TYPES.FILE]: 1 }

function compareByType(a: Sortable, b: Sortable) {
  return typeOrder[a.type] - typeOrder[b.type]
}

// 日志文件按修改时间倒序
function compareLog(a: Sortable, b: Sortable) {
  return compareByType(a, b) || (a.type === APP_FILE_TYPES.FILE
    ? Number(b.updated_at) - Number(a.updated_at)
    : 0)
}

/**
 * 目录类接口（列表、树、搜索）共用的展示过滤，不影响接口对文件的读取权限。
 * 受保护文件同样不展示，保护本身由 access 模块负责。
 * log 模式只保留文件夹与 .log 文件。
 */
export function createEntryFilter({ channel = 'panel', profile = 'common', showDependencies = false, excludePaths = [] }: EntryFilterOptions = {}): EntryFilter {
  const hiddenPaths = new Set([
    ...defaultHiddenPaths,
    ...getProtectedPaths(channel),
    ...excludePaths.map(item => nodePath.resolve(item)),
  ])
  const isLog = profile === 'log'
  return {
    matchName: (name, resolvedPath) => !excludeRegExp.test(name)
      && (showDependencies || !dependencyRegExp.test(name))
      && !hiddenPaths.has(resolvedPath),
    matchStats: isLog
      ? (name, stats) => stats.isDirectory() || name.endsWith('.log')
      : () => true,
    compare: isLog
      ? compareLog
      : compareByType,
  }
}

/**
 * 比较文件名中的时间
 *
 * 文件名格式 yyyy-MM-dd-HH-mm-ss，结果为正表示文件名时间更大；无法解析时返回 0。
 */
function fileNameTimeCompare(fileName: string, time: Date | string): number {
  try {
    const fileTime = parseFileNameDate(fileName)
    const dateTime = new Date(time)
    return fileTime.getTime() - dateTime.getTime()
  }
  catch {
    return 0
  }
}

export function matchesFileTimeRange(fileName: string, startTime: Date | string = '', endTime: Date | string = ''): boolean {
  const matchesStartTime = startTime === '' || fileNameTimeCompare(fileName, startTime) >= 0
  const matchesEndTime = endTime === '' || fileNameTimeCompare(fileName, endTime) <= 0
  return matchesStartTime && matchesEndTime
}
