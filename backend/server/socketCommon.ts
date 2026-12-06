import type { Server, Socket } from 'socket.io'
import type { SocketServerPayloads } from '../core/type/socket'

export const socketCommon = {
  getSocket() {
    return globalThis.io
  },
  setSocket(io: Server) {
    globalThis.io = io
  },
  /** 向所有连接广播 */
  emit<E extends keyof SocketServerPayloads>(name: E, data: SocketServerPayloads[E]) {
    const io = this.getSocket()
    if (io) {
      io.emit(name, data)
    }
  },
  emitTo<E extends keyof SocketServerPayloads>(socket: Socket, name: E, data: SocketServerPayloads[E]) {
    socket.emit(name, data)
  },
}
