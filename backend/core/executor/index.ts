import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import { constants } from 'node:os'
import { SocketEvent } from '../type/socket'
import { getNeatContent } from '../file'
import { socketCommon } from '../../server/socketCommon'
import { randomString } from '../../utils'
import { APP_ROOT_DIR } from '../type'
import { CLI_CMD } from '../type/cli'

export interface ExecTaskInfo {
  startedAt: Date
}

/**
 * 正在运行中的任务（runId → 任务信息）
 */
export const runningExecTasks: Record<string, ExecTaskInfo> = {}

export interface RunOption {
  key: string
  value?: string
}

export interface RunEnv {
  key: string
  value?: string
}

export interface RunnerCallbacks {
  onStdout: (runId: string, data: string) => void
  onStderr: (runId: string, data: string) => void
  onError: (runId: string, err: Error) => void
  onExit: (runId: string, exitCode: number) => void
}

/**
 * 构建命令选项参数数组
 */
export function buildOptionsArgs(options: RunOption[]): string[] {
  return options
    .filter(item => item.key)
    .flatMap(item => (item.value != null && item.value !== '')
      ? [item.key, item.value]
      : [item.key])
}

/**
 * 构建环境变量设置命令字符串
 */
export function buildEnvCmdStr(envs: RunEnv[]): string {
  return envs
    .filter(item => item.key)
    .map(item => `${CLI_CMD.ENVM_EDIT} ${item.key} '${(item.value ?? '').replace(/'/g, '\'\\\'\'')}'`)
    .join(' ; ')
}

/**
 * 构建运行代码文件的 bash 命令模板和参数数组
 *
 * @returns [bashCmdTemplate, args] — bash -c 模板和参数数组
 */
export function buildRunCodeFileCmd(
  filePath: string,
  options: RunOption[] = [],
  envs: RunEnv[] = [],
): [string, string[]] {
  const optionsArgs = buildOptionsArgs(options)
  const envCmdStr = buildEnvCmdStr(envs)
  const baseCmd = `cd ${APP_ROOT_DIR} ; ${envCmdStr
    ? `${envCmdStr} >/dev/null 2>&1 ; `
    : ''}${CLI_CMD.RUN} "$1" "\${@:2}"`
  return [
    baseCmd,
    [filePath, ...optionsArgs],
  ]
}

/**
 * 信号终止时 close 事件的 code 为 null，沿用 shell 的约定折算为 128 + 信号编号
 */
export function toExitCode(code: number | null, signal: NodeJS.Signals | null): number {
  return code ?? (128 + (signal ? constants.signals[signal] : 0))
}

/**
 * 输出只做转发：exec/execFile 会另外累积完整输出，超过 maxBuffer（默认 1MB）后终止子进程
 */
function trackRun(runId: string, child: ChildProcess, callbacks: RunnerCallbacks) {
  let done = false
  runningExecTasks[runId] = {
    startedAt: new Date(),
  }
  child.stdout?.setEncoding('utf-8')
  child.stderr?.setEncoding('utf-8')
  child.stdout?.on('data', (data: string) => {
    callbacks.onStdout(runId, getNeatContent(data))
  })
  child.stderr?.on('data', (data: string) => {
    callbacks.onStderr(runId, getNeatContent(data))
  })
  child.on('error', (err) => {
    if (done)
      return
    done = true
    delete runningExecTasks[runId]
    callbacks.onError(runId, err)
  })
  child.on('close', (code, signal) => {
    if (done)
      return
    done = true
    delete runningExecTasks[runId]
    callbacks.onExit(runId, toExitCode(code, signal))
  })
}

/**
 * 执行 Shell 命令
 *
 * @param cmd 要执行的 shell 命令（原始命令，无需额外处理）
 * @param callbacks 各阶段回调
 * @returns 事件id（runId）
 */
export function runShellCmd(cmd: string, callbacks: RunnerCallbacks): string {
  const runId = randomString(16)
  const child = spawn('/bin/bash', ['-c', `cd ${APP_ROOT_DIR} ; ${cmd}`])
  trackRun(runId, child, callbacks)
  return runId
}

/**
 * 运行代码文件
 *
 * @param filePath 要运行的代码文件路径
 * @param options 命令选项
 * @param envs 环境变量
 * @param callbacks 各阶段回调
 * @param preRunId 由调用方预先指定的 runId（用于调试临时文件与 runId 共享的场景）
 * @returns 事件id（runId）
 */
export function runCodeFile(
  filePath: string,
  options: RunOption[],
  envs: RunEnv[],
  callbacks: RunnerCallbacks,
  preRunId?: string,
): string {
  const runId = preRunId ?? randomString(16)
  const [baseCmd, args] = buildRunCodeFileCmd(filePath, options, envs)
  const child = spawn('bash', ['-c', baseCmd, '--', ...args])
  trackRun(runId, child, callbacks)
  return runId
}

/**
 * 构造空运行回调（不推送任何 Socket 事件）
 */
export function makeNoopRunCallbacks(): RunnerCallbacks {
  return {
    onStdout() {},
    onStderr() {},
    onError() {},
    onExit() {},
  }
}

/**
 * 构造 Socket run:log 事件回调
 */
export function makeSocketRunCallbacks(): RunnerCallbacks {
  const name = SocketEvent.RUN_LOG
  return {
    onStdout(runId, data) {
      socketCommon.emit(name, {
        runId,
        log: data,
        stream: 'stdout',
        over: false,
      })
    },
    onStderr(runId, data) {
      socketCommon.emit(name, {
        runId,
        log: data,
        stream: 'stderr',
        over: false,
      })
    },
    onError(runId, err) {
      socketCommon.emit(name, {
        runId,
        log: err.message,
        stream: 'stderr',
        over: true,
      })
    },
    onExit(runId, exitCode) {
      socketCommon.emit(name, {
        runId,
        over: true,
        exitCode,
      })
    },
  }
}
