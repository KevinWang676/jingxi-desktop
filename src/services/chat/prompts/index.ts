import type { Character } from '../../characters/types.js'
import { cardSection } from './card.js'
import { contractSection } from './contract.js'
import { modeSection } from './mode.js'
import { toolsSection, type ToolsOption } from './tools.js'

export { searchNote, stageNote, stageNoteFor, STAGE_NOTE_ENABLED } from './notes.js'
export type { ToolsOption }

/**
 * 提示词的版本。任何一层的文字有改动时加一；每条回答都记下生成它时的版本（AssistantMessage.promptRev），
 * 之后出现角色走样时可以对上是哪一版提示词、哪个模型。
 */
export const PROMPT_REV = 4

/** 第 6 层的开场白：对话由角色先开口时，告诉模型它已经说过这句话 */
const greetingSection = (greeting: string, zh: boolean): string =>
  zh
    ? `# 开场\n这段对话由你先开口。你已经对用户说过下面这段话，接着往下聊，不要重复它：\n${greeting}`
    : `# Opening\nYou opened this conversation. You have already said the following to the user; carry on from it and do not repeat it:\n${greeting}`

/** 较早的对话整理成的前情提要（见 compaction.ts） */
const summarySection = (summary: string, zh: boolean): string =>
  zh
    ? `# 这段对话的前情提要\n这段对话很长，较早的部分已不在上下文里，下面是你为它整理的提要。把它当作你自己记得的经过，自然地接着聊，不必提起“提要”。\n${summary}`
    : `# Earlier in this conversation\nThis conversation is long; its earlier part is no longer in context, and below is the summary you kept of it. Treat it as what you remember of the conversation and carry on naturally, without mentioning a summary.\n${summary}`

export type SystemPromptInput = {
  character: Character
  zh: boolean
  /** 设置里「怎么称呼我」；只用于「TA 来到我的世界」 */
  userName: string
  /** 用户所在地的名称；只用于「TA 来到我的世界」 */
  place: string
  /** 记忆段落（按对话取的快照）：角色看得到的记忆；故事模式的角色只有它自己名下的 */
  memory: string
  /** 本轮声明的工具：null 不声明，search 表示是否包含搜索 */
  tools: ToolsOption
  /** 这段对话的开场白（创建对话时的快照） */
  greeting?: string
  /** 较早对话的前情提要 */
  summary?: string
}

/**
 * 每次请求的系统提示词，从最稳定的一层排到最易变的一层，服务端的前缀缓存能覆盖绝大部分：
 * 1 角色契约 → 2 角色档案 → 3 关系与模式 → 4 记忆 → 5 工具 → 6 开场白 → 7 前情提要。
 * 只由传入的内容决定：档案、记忆快照与提要不变时，同一段对话每一轮得到的文字逐字相同。
 * 当前时间不写在这里，而是附在每条提问开头（见 stamp.ts）。
 */
export const composeSystemPrompt = (input: SystemPromptInput): string => {
  const { character, zh } = input
  return [
    contractSection(character.name, character.source.title, zh),
    cardSection(character, input.userName, zh),
    modeSection(character, input.place, zh),
    // 谁能看到哪些记忆由记忆模块决定：故事里的角色只带着它自己名下的，现实生活里的一概不带入
    input.memory,
    toolsSection(character, input.tools, zh),
    input.greeting?.trim() ? greetingSection(input.greeting.trim(), zh) : '',
    input.summary ? summarySection(input.summary, zh) : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}
