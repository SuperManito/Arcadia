import type { ConfigDataSystem } from '../type/config'
import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import { getSystemModuleConfig } from '../config'
import { ConfigKeySystem } from '../type/config'
import { CLI_CMD } from '../type/cli'
import { getCronTimezone } from '../cron/engine'
import { cleanLoginLogs, cleanOpenApiLogs, cleanServerLogs } from '../log'
import { cleanReadMessages } from '../message'
import { localDayStart } from '../uptime/tz'
import { UPTIME_CHECK_KEEP_MIN_DAYS, UPTIME_CHECK_KEEP_ROWS, UPTIME_DAILY_KEEP_DAYS } from '../type/uptime'
import db from '../../db'
import { APP_ROOT_DIR } from '../type'

/**
 * 支持的清理类型
 *
 * - `log`：系统日志（操作日志 + 登录日志 + 开放接口日志）+ 代码文件运行日志
 * - `message`：消息中心已读消息
 * - `taskHistory`：定时任务执行统计数据
 * - `uptime`：健康监测检查明细、日聚合与已完结故障
 */
export type CleanupType = 'log' | 'message' | 'taskHistory' | 'uptime'

export const CLEANUP_TYPES: CleanupType[] = [
  'log',
  'message',
  'taskHistory',
  'uptime',
]

/**
 * 日志与数据清理
 *
 * @param days  可选覆盖值；不传则读取各类型对应的配置保留天数，uptime 按监控项数据形态固定保留
 * @param types 可选类型过滤；不传则执行全部类型
 */
export async function runCleanup(
  days?: number | null,
  types: CleanupType[] = CLEANUP_TYPES,
): Promise<Record<string, any>> {
  const result: Record<string, any> = {}

  // 一次性查询所有系统配置（仅在需要读取配置时）
  const config = typeof days === 'number'
    ? null
    : await getSystemModuleConfig()

  // 代码文件运行日志（arcadia rmlog）
  if (types.includes('log')) {
    try {
      const args = typeof days === 'number'
        ? [
            String(days),
          ]
        : []
      await promisify(exec)(`${CLI_CMD.RMLOG} ${args.join(' ')}`.trim(), {
        cwd: APP_ROOT_DIR,
        timeout: 60_000,
      })
    }
    catch {}
  }

  // 系统日志（操作日志 + 登录日志 + 开放接口日志）
  if (types.includes('log')) {
    const [serverResult, loginResult, openApiResult] = await Promise.all([
      cleanServerLogs(getRetentionDays(config, ConfigKeySystem.SERVER_LOG_RETENTION_DAYS, days)),
      cleanLoginLogs(getRetentionDays(config, ConfigKeySystem.LOGIN_LOG_RETENTION_DAYS, days)),
      cleanOpenApiLogs(getRetentionDays(config, ConfigKeySystem.OPEN_API_LOG_RETENTION_DAYS, days)),
    ])
    result.log = { serverLog: serverResult.count, loginLog: loginResult.count, openApiLog: openApiResult.count }
  }

  // 已读消息
  if (types.includes('message')) {
    const retentionDays = getRetentionDays(config, ConfigKeySystem.MESSAGE_RETENTION_DAYS, days)
    const msgResult = await cleanReadMessages(retentionDays)
    result.message = { count: msgResult?.count ?? 0 }
  }

  // 定时任务监控数据
  if (types.includes('taskHistory')) {
    const retentionDays = getRetentionDays(config, ConfigKeySystem.TASK_HISTORY_RETENTION_DAYS, days)
    const cutoffDate = new Date()
    cutoffDate.setDate(cutoffDate.getDate() - retentionDays)
    cutoffDate.setHours(0, 0, 0, 0)
    const taskResult = await db.tasksExecutionStats.deleteMany({
      where: {
        exec_timestamp: {
          lt: cutoffDate.getTime(),
        },
      },
    })
    result.taskHistory = { count: taskResult.count }
  }

  // 健康监测数据
  if (types.includes('uptime')) {
    // 保留量由监控项数据形态决定，不受手动 days 影响：明细按项保条数保证状态条铺满，
    // 另留天数外沿保证 24h 统计的滑窗在短 interval 下不缺数；
    // 日聚合每项每天至多一行，固定窗口覆盖最长统计范围即可
    // 日聚合行按系统时区零点入库，保留线用同一时区对齐，避免宿主机时区不同步导致的边界日整日丢失
    const tz = getCronTimezone()
    const dailyCutoff = localDayStart(new Date(Date.now() - UPTIME_DAILY_KEEP_DAYS * 86_400_000), tz)
    const checkDayCutoff = new Date(Date.now() - UPTIME_CHECK_KEEP_MIN_DAYS * 86_400_000)
    let checkCount = 0
    const monitorIds = await db.$queryRaw<Array<{ monitor_id: number }>>`SELECT DISTINCT monitor_id FROM uptimeCheck`
    for (const { monitor_id } of monitorIds) {
      // better-sqlite3 未编译 UPDATE/DELETE-LIMIT，逐项裁剪走 IN 子查询
      checkCount += await db.$executeRaw`
        DELETE FROM uptimeCheck
        WHERE monitor_id = ${monitor_id}
          AND check_time < ${checkDayCutoff}
          AND id NOT IN (
            SELECT id FROM uptimeCheck
            WHERE monitor_id = ${monitor_id}
            ORDER BY check_time DESC, id DESC
            LIMIT ${UPTIME_CHECK_KEEP_ROWS}
          )
      `
    }
    const dailyResult = await db.uptimeDaily.deleteMany({
      where: {
        day: { lt: dailyCutoff },
      },
    })
    const incidentResult = await db.uptimeIncident.deleteMany({
      where: {
        end_time: { not: null, lt: dailyCutoff },
      },
    })
    result.uptime = { check_count: checkCount, daily_count: dailyResult.count, incident_count: incidentResult.count }
  }

  return result
}

function getRetentionDays(config: ConfigDataSystem | null, key: ConfigKeySystem, override?: number | null): number {
  if (typeof override === 'number')
    return override
  return parseRetentionDays(config![key])
}

/**
 * 解析保留天数配置值，无效值回退到 fallback
 */
function parseRetentionDays(value: string, fallback = 7): number {
  const days = Number.parseInt(value, 10)
  return Number.isFinite(days) && days > 0
    ? days
    : fallback
}
