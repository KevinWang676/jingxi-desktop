/**
 * 本机设置的存取（localStorage）。键名统一以 jingxi: 开头；
 * 早期版本沿用了 chat-demo: 前缀，首次启动时一次性改名（先复制、再删除旧键）。
 */

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

const LEGACY_PREFIX = 'chat-demo:'
const PREFIX = 'jingxi:'
/** 很早的版本把 API Key 明文放在这里；现在密钥只由主进程加密保存，旧值直接删除，不迁移 */
const LEGACY_PLAINTEXT_KEY = 'chat-demo:api-key'

/**
 * 把 chat-demo:* 改名为 jingxi:*。可以重复执行：新键已存在时保留新值（旧键多半是降级后又写入的），
 * 复制成功后才删除旧键，中途失败下次启动接着做。返回改名的条数。
 */
export const migrateLegacyKeys = (storage: KeyValueStore): number => {
  storage.removeItem(LEGACY_PLAINTEXT_KEY)
  const legacy: string[] = []
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index)
    if (key?.startsWith(LEGACY_PREFIX)) {
      legacy.push(key)
    }
  }
  let moved = 0
  for (const key of legacy) {
    const next = PREFIX + key.slice(LEGACY_PREFIX.length)
    const value = storage.getItem(key)
    if (value !== null && storage.getItem(next) === null) {
      storage.setItem(next, value)
      moved += 1
    }
    storage.removeItem(key)
  }
  return moved
}

try {
  // 各个 store 在模块加载时就读取设置：改名必须先于它们完成，所以放在这个被最先导入的模块里。
  if (typeof localStorage !== 'undefined') {
    migrateLegacyKeys(localStorage)
  }
} catch {
  // 存储不可用时按没有保存过任何设置处理
}

export const readLocal = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** 写入；传 null 删除。存储不可用时只在内存中生效 */
export const writeLocal = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在本次运行中有效
  }
}
