import type { APP_DIR_TYPE, APP_FILE_TYPES } from '../type'

export interface FileList {
  title: string // 目录名
  path: string // 目录路径
  type: APP_FILE_TYPES // 文件类型
  updated_at: Date // 修改时间
  created_at: Date // 创建时间
  count?: number // 目录子项数量（仅在 showCount 选项开启时存在）
  children: FileListItem[]
}

export interface FileListItem {
  name: string // 文件或目录名称
  path: string // 文件或目录路径
  type: APP_FILE_TYPES // 文件类型
  updated_at: Date // 修改时间
  created_at: Date // 创建时间
  count?: number // 目录子项数量（仅 type 为 folder 时存在，由 showCount 选项控制）
}

export interface FileTree {
  path: string // 绝对路径
  title: string // 目录名称
  type: APP_FILE_TYPES // 文件类型
  updated_at: Date // 修改时间
  created_at: Date // 创建时间
  children: (FileTree | FileTreeItem)[]
}

export interface FileTreeItem {
  name: string // 文件或目录名称
  path: string // 文件或目录路径
  type: APP_FILE_TYPES // 文件类型
  updated_at: Date // 修改时间
  created_at: Date // 创建时间
}

export interface FileTreeParams {
  type: APP_DIR_TYPE
  search: string
  startTime: Date | string
  endTime: Date | string
  onlyDir: boolean
}

export interface SearchFileTreeParams {
  search: string
}

export interface SearchLogFileTreeParams {
  search: string
  startTime: string
  endTime: string
}

export interface CodeFileResolveResult {
  path: string
  runPath: string
  name: string
  cron: string
  tags: string
}
