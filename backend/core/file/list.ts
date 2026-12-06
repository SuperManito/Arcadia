import type { FileChannel } from './access'
import type { FileList } from './types'
import type { DirEntry } from './walker'
import fs from 'node:fs'
import nodePath from 'node:path'
import { APP_FILE_TYPES } from '../type'
import { createEntryFilter } from './filter'
import { transferFsError } from './fsError'
import { listEntryNames, readEntries, toFileItem } from './walker'

/**
 * 获取文件列表（仅一层，非递归）
 *
 * showCount 为 true 时目录条目附带 count 字段，并在结果上返回当前目录的条目数。
 */
export function getFileList(dirPath: string, showCount: boolean = false, channel: FileChannel = 'panel'): FileList {
  const filter = createEntryFilter({ channel, showDependencies: true })
  let entries: DirEntry[]
  let dirStats: fs.Stats
  try {
    entries = readEntries(dirPath, filter)
    dirStats = fs.statSync(dirPath)
  }
  catch (err) {
    transferFsError(err)
  }
  const children = entries
    .map((entry) => {
      const item = toFileItem(entry)
      if (showCount && item.type === APP_FILE_TYPES.FOLDER) {
        try {
          item.count = listEntryNames(entry.path, filter).length
        }
        catch {
          item.count = 0
        }
      }
      return item
    })
    .sort(filter.compare)
  const result: FileList = {
    path: dirPath,
    title: nodePath.basename(dirPath),
    type: APP_FILE_TYPES.FOLDER,
    updated_at: dirStats.mtime,
    created_at: dirStats.birthtime,
    children,
  }
  if (showCount) {
    result.count = children.length
  }
  return result
}
