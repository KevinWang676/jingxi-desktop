import type { Character } from '../characters/types.js'
import { getRegionName, provinces } from '../location.js'
import { getMemoryPrompt } from '../memory/store.js'
import { useSettings } from '../settings.js'
import { composeSystemPrompt, type ToolsOption } from './prompts/index.js'

const placeName = () => {
  const { locale, location } = useSettings.getState()
  if (!location) {
    return ''
  }
  if (location.region === 'CN' && locale === 'zh-CN') {
    const province = provinces.find((item) => item.code === location.province)
    const city = province?.cities.find((item) => item.code === location.city)
    return city?.name ?? province?.name ?? getRegionName('CN', locale)
  }
  return getRegionName(location.region, locale)
}

/**
 * 每次请求的系统提示词：把当前的设置、记忆快照与角色档案交给 prompts/ 拼成文字（各层的内容与顺序见那里）。
 * 整个对话中保持不变（记忆按对话取快照，时间写在提问里），服务端的前缀缓存可以一直复用；
 * 用户中途修改了角色档案，从下一条消息起生效。
 */
export const buildSystemPrompt = (options: {
  /** 这段对话的角色 */
  character: Character
  /** 本轮声明的工具：null 不声明，search 表示是否包含搜索 */
  tools: ToolsOption
  /** 记忆快照所属的对话 */
  sessionId?: string
  /** 这段对话的开场白 */
  greeting?: string
  /** 较早对话的前情提要 */
  summary?: string
  /** 不带记忆（内容审核拦下了带记忆的请求时，换这一份重试） */
  withoutMemory?: boolean
}): string => {
  const { character } = options
  const { locale, userName } = useSettings.getState()
  return composeSystemPrompt({
    character,
    zh: locale === 'zh-CN',
    userName,
    place: placeName(),
    // 角色看得到的记忆：「我走进 TA 的世界」的角色只有它自己名下的（见 memory/core.ts 的 isSealed）
    memory: options.withoutMemory ? '' : getMemoryPrompt(options.sessionId, character.id),
    tools: options.tools,
    greeting: options.greeting,
    summary: options.summary,
  })
}
