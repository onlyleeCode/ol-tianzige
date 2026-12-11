/**
 * 会话 ID 生成（TC-D-03：会话 ID 需跨会话全局唯一；v1 stroke.id=Date.now() 不满足该要求，
 * 因此 sessionId 独立使用 UUID v4，v1 stroke.id 保持原状不动以实现零回归）。
 */

/** 生成 RFC 4122 v4 UUID（优先 crypto.randomUUID，非安全上下文回退 getRandomValues 手工拼装） */
export function createSessionId(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID()
  }
  if (!c || typeof c.getRandomValues !== 'function') {
    // 极端环境兜底：不保证密码学强度，但保证格式与时间维度的唯一性
    return `sid-${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`
  }
  const bytes = new Uint8Array(16)
  c.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40 // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // variant 10xx
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
