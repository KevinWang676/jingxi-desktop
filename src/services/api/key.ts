/**
 * 鲸喜密钥的状态（GET /v1/key 的响应）：种类、当日用量与额度、重置时间、三项服务是否可用、给用户的通知。
 * 只做解析与计算；请求在 keyStatus.ts。
 */

/** modelTokens：模型读写的 token 数（提问与回答合计）；按 token 计费之后，对话的额度看请求数与 token 数中先用完的那个 */
export type KeyUsage = { model: number; modelTokens: number; voiceChars: number; search: number }

export type KeyInfo = {
  id: string
  /** jx：官网发放的密钥；office：更早由管理员发放的密钥 */
  kind: 'jx' | 'office'
  /** 今天已经用掉的：模型请求数、朗读的字数、搜索与网页阅读的次数 */
  usage: KeyUsage
  /** 每天的额度；null 表示这把密钥不限量 */
  limits: KeyUsage | null
  /** 额度下一次重置的时间（毫秒）；服务端没有给出时为 null */
  resetAt: number | null
  services: { model: boolean; voice: boolean; search: boolean }
  /** 服务端给所有用户的通知（如模型更换的预告）；同一条只显示一次 */
  notice: { id: string; text: string; url: string } | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

const readUsage = (value: unknown): KeyUsage => {
  const raw = isRecord(value) ? value : {}
  return {
    model: count(raw.model),
    modelTokens: count(raw.model_tokens),
    voiceChars: count(raw.voice_chars),
    search: count(raw.search),
  }
}

/** 解析 /v1/key 的响应；结构不对时返回 null */
export const parseKeyInfo = (value: unknown): KeyInfo | null => {
  if (!isRecord(value) || typeof value.id !== 'string' || !isRecord(value.usage)) {
    return null
  }
  const services = isRecord(value.services) ? value.services : {}
  const notice = isRecord(value.notice) ? value.notice : null
  const reset = typeof value.reset_at === 'string' ? Date.parse(value.reset_at) : NaN
  const url = notice && typeof notice.url === 'string' ? notice.url.trim() : ''
  return {
    id: value.id.slice(0, 80),
    kind: value.kind === 'office' ? 'office' : 'jx',
    usage: readUsage(value.usage),
    limits: isRecord(value.limits) ? readUsage(value.limits) : null,
    resetAt: Number.isFinite(reset) ? reset : null,
    services: {
      // 没有写明的服务视为可用：旧版入口不返回这个字段
      model: services.model !== false,
      voice: services.voice !== false,
      search: services.search !== false,
    },
    notice:
      notice && typeof notice.id === 'string' && typeof notice.text === 'string' && notice.text
        ? {
            id: notice.id.slice(0, 80),
            text: notice.text.slice(0, 500),
            // 通知里的链接只接受 https，交给系统浏览器打开
            url: /^https:\/\//i.test(url) ? url.slice(0, 500) : '',
          }
        : null,
  }
}

/** 一项服务今天用掉的比例（0–1）；不限量时为 null */
export const usageRatio = (used: number, limit: number | undefined): number | null =>
  limit === undefined || limit <= 0 ? null : Math.min(1, used / limit)

/**
 * 对话今天用掉的比例：请求数与 token 数各有额度，取用得更多的那一项。
 * 不限量时为 null；旧版入口没有 token 额度（0）时只看请求数。
 */
export const modelUsageRatio = (info: Pick<KeyInfo, 'usage' | 'limits'>): number | null => {
  const requests = usageRatio(info.usage.model, info.limits?.model)
  const tokens = info.limits?.modelTokens
    ? usageRatio(info.usage.modelTokens, info.limits.modelTokens)
    : null
  return requests === null && tokens === null ? null : Math.max(requests ?? 0, tokens ?? 0)
}

const pad = (value: number) => String(value).padStart(2, '0')

/**
 * 额度恢复的时间，写给用户看：今天之内写钟点，明天写「明天 0 点」「明天 08:00」，再往后写日期。
 * 额度按北京时间 0 点重置，在别的时区看到的是当地对应的钟点。
 */
export const formatResetTime = (resetAt: number | null, now: number, zh: boolean): string => {
  const fallback = zh ? '明天 0 点' : 'at midnight'
  if (resetAt === null || resetAt <= now) {
    return fallback
  }
  const reset = new Date(resetAt)
  const today = new Date(now).setHours(0, 0, 0, 0)
  const days = Math.round((new Date(resetAt).setHours(0, 0, 0, 0) - today) / 86_400_000)
  const midnight = reset.getHours() === 0 && reset.getMinutes() === 0
  const clock = `${pad(reset.getHours())}:${pad(reset.getMinutes())}`
  if (days <= 0) {
    return zh ? `今天 ${clock}` : `today at ${clock}`
  }
  if (days === 1) {
    return zh ? `明天 ${midnight ? '0 点' : clock}` : `tomorrow at ${midnight ? 'midnight' : clock}`
  }
  const date = `${reset.getMonth() + 1}${zh ? ' 月 ' : '/'}${reset.getDate()}${zh ? ' 日' : ''}`
  return zh ? `${date} ${clock}` : `on ${date} at ${clock}`
}
