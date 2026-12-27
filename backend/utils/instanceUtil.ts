/**
 * 是否为多进程部署下的主实例。
 * 变量不存在视为直调启动即主实例；pm2 注入实例编号，仅 '0' 为主实例，空串按非主实例处理。
 */
export function isPrimaryNodeInstance(): boolean {
  const instance = process.env.NODE_APP_INSTANCE
  return instance === undefined || instance === '0'
}
