/**
 * 鲸喜自己的服务：模型、声音与联网搜索都在同一个接口地址后面，凭一把鲸喜密钥使用。
 * 入口检查密钥、统计当日用量，再把请求转给各自的服务。主进程和界面进程都从这里读取，保证两边一致。
 * 地址不是秘密，可以写在源码里；密钥只保存在用户电脑的系统钥匙串中。
 */

/** 统一接口的地址。之后会迁到 https://api.jingxiriji.com */
export const BUILTIN_API_ORIGIN = 'https://jingxi.cbd-ai.com'

/** 内置模型服务的 ID：与用户添加的服务（p-xxxx）区分 */
export const BUILTIN_ID = 'jingxi'

export const BUILTIN_PROVIDER = {
  id: BUILTIN_ID,
  name: '鲸喜',
  /** OpenAI 兼容：POST /v1/chat/completions、GET /v1/models；GET /v1/key 返回密钥状态与当日用量 */
  baseUrl: `${BUILTIN_API_ORIGIN}/v1`,
  /** 鲸喜服务提供的模型；服务端只提供这一个，请求里的名称只作记录 */
  model: 'qwen4-35b-a3b',
  /** 思考模式由请求参数 chat_template_kwargs.enable_thinking 切换，不换模型 */
  reasoningModel: '',
  vision: true,
} as const

/** 搜索与网页阅读：POST /v1/search 与 /v1/read，站点图标 GET /v1/icon，与模型同一个地址、同一把密钥 */
export const BUILTIN_SEARCH_ORIGIN = BUILTIN_API_ORIGIN

/** 声音合成：POST /v1/tts（朗读功能使用，同一把密钥） */
export const BUILTIN_VOICE_URL = `${BUILTIN_API_ORIGIN}/v1/tts`

/** 鲸喜密钥在密钥库中的名称 */
export const BUILTIN_SECRET = 'jingxi'

/** 官网发放的密钥：jx- 加 40 位字母数字。更早由管理员发放的密钥格式不同，同样可以使用。 */
export const JX_KEY_PATTERN = /^jx-[A-Za-z0-9]{40}$/

/** 官网：注册领取密钥、查看与重置密钥 */
export const WEBSITE_REGISTER_URL = 'https://jingxiriji.com/register'
export const WEBSITE_KEY_URL = 'https://jingxiriji.com/key'

/** 密钥的掩码写法，如 jx-a3F9…k2Qd：确认或展示时不露出完整的密钥 */
export const maskKey = (key: string) =>
  key.length > 12 ? `${key.slice(0, 7)}…${key.slice(-4)}` : `${key.slice(0, 3)}…`
