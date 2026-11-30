import type { CodeFileResolveResult } from './types'
import { execFile } from 'node:child_process'
import { logger } from '../../utils/logger'
import { APP_FILE_PATH } from '../type'

/**
 * 解析代码文件（获取定时表达式等信息）
 */
export async function codeFileResolve(filePath: string): Promise<CodeFileResolveResult> {
  return new Promise((resolve, reject) => execFile('bash', [APP_FILE_PATH.RESOLVE_SCRIPT, filePath], { encoding: 'utf8' }, (error, stdout) => {
    if (error) {
      logger.error('解析代码文件失败', filePath, '=>', error?.message || error)
      const enhancedError = new Error(`解析代码文件失败：${error?.message}`)
      enhancedError.cause = error
      reject(enhancedError)
    }
    else {
      try {
        const result = stdout.split('\n').filter(it => it.trim().length > 0)
        resolve(JSON.parse(result[result.length - 1]))
      }
      catch (e: any) {
        logger.error('解析代码文件失败', filePath, '=>', e.message || e)
        const parseError = new Error(`解析代码文件失败：${e.message}`)
        parseError.cause = e
        reject(parseError)
      }
    }
  }))
}
