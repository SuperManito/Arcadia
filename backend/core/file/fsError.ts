import { getFsErrorMessage, isFsError } from '../../utils/errorUtil'

// fs 原生错误保留原结构，仅翻译 message
export function transferFsError(err: unknown): never {
  if (err instanceof Error && isFsError(err))
    err.message = getFsErrorMessage(err)
  throw err
}
