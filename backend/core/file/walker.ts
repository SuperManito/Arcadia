import type { EntryFilter } from './filter'
import type { FileListItem, FileTree, FileTreeItem } from './types'
import fs from 'node:fs'
import nodePath from 'node:path'
import { APP_FILE_TYPES } from '../type'

export interface DirEntry {
  name: string
  path: string
  stats: fs.Stats
  isLink: boolean
}

interface TreeOptions {
  filter: EntryFilter
  // 条目（文件，或已构建完成的目录）是否保留
  keep: (item: FileTree | FileTreeItem) => boolean
}

export function isFolderNode(item: FileTree | FileTreeItem): item is FileTree {
  return item.type === APP_FILE_TYPES.FOLDER
}

export function toFileItem({ name, path, stats }: DirEntry): FileListItem {
  return {
    path,
    name,
    type: stats.isDirectory()
      ? APP_FILE_TYPES.FOLDER
      : APP_FILE_TYPES.FILE,
    updated_at: stats.mtime,
    created_at: stats.birthtime,
  }
}

// 不读取 stat，用于只需要数量的场景
export function listEntryNames(dirPath: string, filter: EntryFilter): string[] {
  const resolvedDir = nodePath.resolve(dirPath)
  return fs.readdirSync(dirPath).filter(name => filter.matchName(name, nodePath.join(resolvedDir, name)))
}

export function readEntries(dirPath: string, filter: EntryFilter): DirEntry[] {
  const entries: DirEntry[] = []
  for (const name of listEntryNames(dirPath, filter)) {
    const path = nodePath.join(dirPath, name)
    // 先 lstat：普通条目只需一次系统调用，符号链接再补一次 stat 取目标信息
    const lstats = fs.lstatSync(path)
    const isLink = lstats.isSymbolicLink()
    const stats = isLink
      ? fs.statSync(path)
      : lstats
    if (filter.matchStats(name, stats)) {
      entries.push({ name, path, stats, isLink })
    }
  }
  return entries
}

/**
 * 递归构建目录树，指向祖先目录的符号链接会被跳过以避免无限递归。
 */
export function buildTree(rootDir: string, { filter, keep }: TreeOptions): FileTree {
  const readDir = (dirPath: string, ancestors: Set<string>): FileTree => {
    const dirStats = fs.statSync(dirPath)
    const children: (FileTree | FileTreeItem)[] = []
    for (const entry of readEntries(dirPath, filter)) {
      let item: FileTree | FileTreeItem
      if (entry.stats.isDirectory()) {
        let nextAncestors = ancestors
        if (entry.isLink) {
          const realPath = fs.realpathSync(entry.path)
          if (ancestors.has(realPath)) {
            continue
          }
          nextAncestors = new Set(ancestors).add(realPath)
        }
        item = readDir(entry.path, nextAncestors)
      }
      else {
        item = toFileItem(entry)
      }
      if (keep(item)) {
        children.push(item)
      }
    }
    return {
      path: dirPath,
      title: nodePath.basename(dirPath),
      type: APP_FILE_TYPES.FOLDER,
      updated_at: dirStats.mtime,
      created_at: dirStats.birthtime,
      children: children.sort(filter.compare),
    }
  }
  return readDir(rootDir, new Set([
    fs.realpathSync(rootDir),
  ]))
}
