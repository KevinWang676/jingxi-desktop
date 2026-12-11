import type { TranslationMessage } from '../../i18n/index.js'
import type { ApiErrorKind } from '../api/client.js'
import type { MemoryChange } from '../memory/core.js'
import type {
  MessageUsage,
  ServerToolBlock,
  StopDetails,
  StopReason,
  TextCitation,
} from '../api/types.js'

/**
 * 消息附件。id 是本地标识（原件按它保存在本机文件库，所有引用同一 id 的消息共用一份），
 * 导入的附件沿用导出产物里的文件 ID；本地没有原件的附件只展示文件名，不进入请求。
 * 附件不上传到任何文件服务：发送时由本机原件转成消息内容（见 localFiles.ts）。
 */
export type FileAttachment = {
  id: string
  name: string
  size: number
  /** 附件类别；导入时沿用归档的 is_image，不由 MIME 识别结果决定。 */
  isImage: boolean
  /** 具体 MIME；导入时没有原件或无法识别的为空字符串，不影响图片身份。 */
  mimeType: string
}

/** 本地消息的分支关系；字段缺省时按线性消息列表处理。 */
type MessageBranch = {
  parentId?: string | null
  /** 当前选中的下一条消息；切换版本时保留每条分支原有的选择。 */
  selectedChildId?: string
}

export type UserMessage = MessageBranch & {
  id: string
  role: 'user'
  content: string
  files: FileAttachment[]
  createdAt: number
}

/** 思考块：思考内容的增量累积而成；历史轮次的思考不回传给模型 */
export type ThinkingPart = {
  type: 'thinking'
  thinking: string
  signature?: string
  /** 开始思考的时间；没有事件时间的历史块缺省 */
  startedAt?: number
  /** 思考结束（或回复结束）的时间 */
  endedAt?: number
  /** 仅有耗时、没有事件时间时保存秒数。 */
  elapsedSeconds?: number
}

/** 文本块：正文的增量累积而成；citations 只出现在导入的历史里 */
export type TextPart = {
  type: 'text'
  text: string
  citations?: TextCitation[]
  /** 服务端提示文案，仅用于展示，不作为模型回答参与上下文或续写。 */
  isTemplate?: boolean
}

/** 联网工具的调用与结果块（结构见 api/types.ts）；历史请求只回传最终回答的正文 */
export type ReplyBlock = ThinkingPart | TextPart | ServerToolBlock

/**
 * pending：已发出请求，还没收到内容；streaming：正在接收；
 * done：正常结束；stopped：用户停止或页面关闭；error：请求或流出错
 */
export type ReplyStatus = 'pending' | 'streaming' | 'done' | 'stopped' | 'error'

export type AssistantMessage = MessageBranch & {
  id: string
  role: 'assistant'
  createdAt: number
  /** 未记录模型时为 null，续写使用当前默认模型。 */
  model: string | null
  /** 生成这条回答时提示词的版本（prompts/index.ts 的 PROMPT_REV）；导入的与更早的回答没有 */
  promptRev?: number
  /** 生成这条回答的模型服务 ID；缺省为内置的鲸喜服务 */
  provider?: string
  /** 这条回答之后对长期记忆做的修改，用于展示与撤销 */
  memory?: MemoryChange[]
  /** 上述修改已被用户撤销 */
  memoryUndone?: boolean
  /** 请求时是否开启深度思考 */
  thinking?: boolean
  /** 请求时是否声明搜索工具 web_search */
  search?: boolean
  /**
   * false：这条回答不显示引用角标。故事模式里联网只用来在幕后核对原作，正文里的 [citation:N] 一律去掉，
   * 来源仍可在来源面板里查看。缺省为显示。
   */
  citations?: boolean
  /** 是否允许作为续写前缀；仍需满足回复状态与内容限制。 */
  prefix: boolean
  status: ReplyStatus
  /** 可识别的内容块按接收顺序排列；续写产生的块追加在已有块之后 */
  blocks: ReplyBlock[]
  stopReason?: StopReason
  stopDetails?: StopDetails
  /** 最近一次请求的用量，续写后更新 */
  usage?: MessageUsage
  error?: {
    kind: ApiErrorKind
    message: string
    status?: number
    /** 服务端给出的错误代码，如鲸喜接口的 quota_exceeded、key_disabled（见 api/errors.ts） */
    code?: string
    localMessage?: TranslationMessage
  }
}

export type Message = UserMessage | AssistantMessage

export type Session = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** 包含所有分支的消息，按创建顺序存储。 */
  messages: Message[]
  /** undefined 表示线性消息列表；null 表示空会话。 */
  rootMessageId?: string | null
  /**
   * 请求上下文的起点：对话超出模型上下文长度后，从这条提问开始发送，更早的消息只保存在本机。
   * 缺省时发送当前分支的全部历史。
   */
  contextStartId?: string
  /**
   * 上下文起点之前的对话整理成的前情提要（自动整理，见 compaction.ts）。
   * startId 是整理时的上下文起点：只有它仍是当前起点、且在当前分支上时才随请求发送。
   */
  contextSummary?: { startId: string; text: string; createdAt: number }
  /** 已提炼过记忆的最后一条回答；之后的对话在对话停下来、离开对话或攒够十轮时一起处理 */
  memoryCursor?: string
  /**
   * 这段对话的摘要：聊了什么、停在哪里（两三句，提炼记忆时一并写下）。at 是摘要所覆盖的最后一条回答的时间，
   * upTo 是那条回答。用于角色的「最近聊过」，之后的日记也读它。
   */
  summary?: { text: string; at: number; upTo: string }
  /** 本对话的聊天背景：缺省跟随默认背景，null 为不使用背景，其余为背景图库中的 ID。 */
  backgroundId?: string | null
  /** 这段对话的角色。旧对话与导入的历史没有这个字段，一律按内置角色鲸喜处理（不必改写旧文件）。 */
  characterId?: string
  /**
   * 角色的开场白：创建对话时从角色档案取的快照，显示在对话最上方，并写进系统提示词。
   * 不是消息树的一部分，不能编辑、重新生成或分支；之后档案里的开场白改了，这段对话仍是当时那一句。
   */
  greeting?: string
  /** 无痕聊天：开始对话时选定。这段对话照常读取记忆，但不提炼记忆、不写摘要，也不进入日记 */
  incognito?: boolean
  /**
   * 对话进行中角色档案被修改的位置：在 afterMessageId 这条消息之后显示一条「角色设定已更新」的分隔线。
   * 只用于界面，不进入请求。
   */
  cardUpdates?: { afterMessageId: string; at: number }[]
}

/** 会话列表元数据；消息只在打开会话时加载。 */
export type SessionSummary = Pick<
  Session,
  'id' | 'title' | 'createdAt' | 'updatedAt' | 'characterId' | 'incognito' | 'summary'
>

/** 显式提取字段，避免将完整会话的消息带进列表。 */
export const toSessionSummary = (session: SessionSummary): SessionSummary => ({
  id: session.id,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  ...(session.characterId === undefined ? {} : { characterId: session.characterId }),
  ...(session.summary === undefined ? {} : { summary: session.summary }),
  ...(session.incognito === true ? { incognito: true } : {}),
})
