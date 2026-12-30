export enum SocketEvent {
  RUN_LOG = 'run:log',
  TASK_STARTED = 'task:started',
  TASK_COMPLETED = 'task:completed',
  DEP_OPERATE = 'dep:operate',
  MESSAGE_NEW = 'message:new',
  UPDATE_REFRESH = 'update:refresh',
  DAEMON_LOG_SUBSCRIBE = 'daemon:log:subscribe',
  DAEMON_LOG_UNSUBSCRIBE = 'daemon:log:unsubscribe',
  DAEMON_LOG_DATA = 'daemon:log:data',
  TERMINAL_SPAWN = 'terminal:spawn',
  TERMINAL_INPUT = 'terminal:input',
  TERMINAL_RESIZE = 'terminal:resize',
  TERMINAL_READY = 'terminal:ready',
  TERMINAL_OUTPUT = 'terminal:output',
  TERMINAL_EXIT = 'terminal:exit',
  TERMINAL_ERROR = 'terminal:error',
  UPTIME_STATUS = 'uptime:status',
}

export interface RunLogPayload {
  runId: string
  over: boolean
  log?: string
  stream?: 'stdout' | 'stderr'
  exitCode?: number
}

export interface TaskStartedPayload {
  taskId: number
  taskName: string
  taskType: string
  manual: boolean
  startedAt: string
}

export interface TaskCompletedPayload {
  taskId: number
  taskName: string
  taskType: string
  manual: boolean
  completedAt: string
  duration: number
  success: boolean
}

export interface DepOperatePayload {
  id: number
  status: number
  installed_ver?: string
  last_error?: string
}

export interface MessageNewPayload {
  id: number
  category: string
  type: string
  title: string
  create_time: string
}

export interface UptimeStatusPayload {
  monitorId: number
}

/** 服务端推送事件与载荷的唯一映射；无数据的事件载荷为空对象 */
export interface SocketServerPayloads {
  [SocketEvent.RUN_LOG]: RunLogPayload
  [SocketEvent.TASK_STARTED]: TaskStartedPayload
  [SocketEvent.TASK_COMPLETED]: TaskCompletedPayload
  [SocketEvent.DEP_OPERATE]: DepOperatePayload
  [SocketEvent.MESSAGE_NEW]: MessageNewPayload
  [SocketEvent.UPDATE_REFRESH]: Record<string, never>
  [SocketEvent.UPTIME_STATUS]: UptimeStatusPayload
  [SocketEvent.DAEMON_LOG_DATA]: { id: number, content: string }
  [SocketEvent.TERMINAL_READY]: Record<string, never>
  [SocketEvent.TERMINAL_OUTPUT]: { data: string }
  [SocketEvent.TERMINAL_EXIT]: { exitCode: number }
  [SocketEvent.TERMINAL_ERROR]: { message: string }
}
