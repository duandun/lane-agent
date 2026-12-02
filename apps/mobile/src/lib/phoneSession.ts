import { EVENTS } from '@lane/protocol'
import type { PhoneForm, PhoneFormValue, PhoneMessage } from '@lane/protocol'
import { io, type Socket } from 'socket.io-client'

export type PhoneState = {
  messages: PhoneMessage[]
  form: PhoneForm | null
  connected: boolean
  working: boolean
  transport: 'lan' | 'relay' | null
}

const EMPTY: PhoneState = {
  messages: [],
  form: null,
  connected: false,
  working: false,
  transport: null,
}

type Session = {
  key: string
  code: string
  state: PhoneState
  socket: Socket | null
  presence: Socket | null
  fellBack: boolean
  closed: boolean
  listeners: Set<() => void>
}

// 模块级单例：在手机页和监控页之间切换时保持连接，不重新探测/握手。
let session: Session | null = null

function notify(current: Session) {
  for (const listener of current.listeners) listener()
}

function patch(current: Session, next: Partial<PhoneState>) {
  current.state = { ...current.state, ...next }
  notify(current)
}

function stopPresence(current: Session) {
  current.presence?.disconnect()
  current.presence = null
}

// 局域网直连不经过中继，监控页看不到；额外挂一个只上报在线状态的中继连接。
function startPresence(current: Session) {
  if (current.presence) return
  const socket = io()
  current.presence = socket
  socket.on('connect', () =>
    socket.emit(EVENTS.phoneJoin, { code: current.code, presence: true })
  )
}

function attach(current: Session, socket: Socket, kind: 'lan' | 'relay') {
  if (kind === 'lan') startPresence(current)
  else stopPresence(current)
  current.socket = socket
  patch(current, { transport: kind })

  const onConnect = () => {
    patch(current, { connected: true })
    socket.emit(EVENTS.phoneJoin, { code: current.code })
    // 加入房间后请 agent 补一次当前对话。
    socket.emit(EVENTS.agentSync, { code: current.code })
  }
  // 局域网 socket 在探测成功后才 attach，此时已经连上，不会再触发 connect。
  if (socket.connected) onConnect()
  else socket.on('connect', onConnect)

  socket.on('disconnect', () => {
    patch(current, { connected: false, working: false })
    if (kind === 'lan' && !current.fellBack && !current.closed) {
      current.fellBack = true
      stopPresence(current)
      socket.disconnect()
      attach(current, io(), 'relay')
    }
  })
  socket.on(EVENTS.agentMessages, (payload: { messages?: PhoneMessage[]; working?: boolean }) => {
    patch(current, { messages: payload.messages ?? [], working: payload.working === true })
  })
  socket.on(EVENTS.agentForm, (payload: { form?: PhoneForm | null }) => {
    const next = payload?.form
    const ok =
      next &&
      typeof next.id === 'string' &&
      Array.isArray(next.fields) &&
      next.fields.every(
        (field) => field && typeof field.key === 'string' && typeof field.type === 'string'
      )
    patch(current, { form: ok ? next : null })
  })
}

async function connectLan(current: Session, origins: string[], token: string) {
  for (const origin of origins) {
    if (current.closed) return
    const socket = io(origin, {
      transports: ['websocket'],
      auth: { token },
      reconnection: false,
      timeout: 1200,
    })
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 1600)
      socket.once('connect', () => {
        clearTimeout(timer)
        resolve(true)
      })
      socket.once('connect_error', () => {
        clearTimeout(timer)
        resolve(false)
      })
    })
    if (ok && !current.closed) {
      attach(current, socket, 'lan')
      return
    }
    socket.close()
  }
  if (!current.closed) attach(current, io(), 'relay')
}

function teardown(current: Session | null) {
  if (!current) return
  current.closed = true
  stopPresence(current)
  current.socket?.disconnect()
  current.socket = null
}

/** 同一组连接参数只建立一次连接；切路由回来直接复用。 */
export function ensurePhoneSession(code: string, lanOrigins: string[], lanToken: string): void {
  const key = JSON.stringify([code, lanOrigins, lanToken])
  if (session?.key === key && !session.closed) return
  teardown(session)
  const current: Session = {
    key,
    code,
    state: { ...EMPTY },
    socket: null,
    presence: null,
    fellBack: false,
    closed: false,
    listeners: new Set(),
  }
  session = current
  if (lanOrigins.length && lanToken) void connectLan(current, lanOrigins, lanToken)
  else attach(current, io(), 'relay')
}

export function getPhoneState(): PhoneState {
  return session ? session.state : EMPTY
}

export function subscribePhone(listener: () => void): () => void {
  const current = session
  if (!current) return () => {}
  current.listeners.add(listener)
  return () => current.listeners.delete(listener)
}

export function sendPhoneMessage(msg: string, code: string): boolean {
  const socket = session?.socket
  if (!socket?.connected) return false
  socket.emit(EVENTS.chatMessage, { msg, code })
  return true
}

export function answerPhoneForm(
  code: string,
  formID: string,
  answer: Record<string, PhoneFormValue>
): void {
  session?.socket?.emit(EVENTS.formAnswer, { code, formID, answer })
}

export function cancelPhoneForm(code: string, formID: string): void {
  session?.socket?.emit(EVENTS.formAnswer, { code, formID, cancel: true })
}
