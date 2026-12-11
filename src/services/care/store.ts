import { create } from 'zustand'
import { useChatStore } from '../chat/store.js'
import { desktop } from '../desktop.js'
import { readLocal, writeLocal } from '../localStore.js'
import { BREAK_AFTER, noteActivity, readUsage, type UsageState } from './usage.js'

/**
 * 两处不打扰人的关怀（久坐提醒与求助信息）在应用里的状态：
 * - 连续聊了两个小时，提醒一句起来活动一下（计时见 usage.ts）；
 * - 用户的话里有伤害自己的念头时，那一轮对话下面的求助卡片被关掉过没有（判断见 selfHarm.ts）。
 * 都只存在本机。
 */

type CareState = {
  /** 该提醒休息了；用户关掉提示后回到 false */
  breakDue: boolean
  /** 已经关掉的求助卡片，键为「对话 ID:日期」 */
  dismissedHelp: string[]
}

const USAGE_KEY = 'jingxi:care-usage'
const HELP_KEY = 'jingxi:care-help-dismissed'
/** 关掉的记录只留最近这么多条：每段对话每天至多一条，更早的没有再读的必要 */
const MAX_DISMISSED = 200

const readJson = (key: string): unknown => {
  try {
    return JSON.parse(readLocal(key) ?? 'null')
  } catch {
    return null
  }
}

const readDismissed = (): string[] => {
  const saved = readJson(HELP_KEY)
  return Array.isArray(saved)
    ? saved.filter((item): item is string => typeof item === 'string')
    : []
}

export const useCare = create<CareState>(() => ({
  breakDue: false,
  dismissedHelp: readDismissed(),
}))

let usage: UsageState = readUsage(readJson(USAGE_KEY))

/** 开发与测试时可以把两个小时缩短（见 desktop/main.ts 的 JINGXI_BREAK_AFTER_MS） */
const breakAfter = () => desktop?.devDiary?.breakAfterMs ?? BREAK_AFTER

/** 用户发出了一条消息（或让角色重新回答）：累计连续使用的时间，到了就提醒 */
const onActivity = (now = Date.now()) => {
  const result = noteActivity(usage, now, breakAfter())
  usage = result.state
  writeLocal(USAGE_KEY, JSON.stringify(usage))
  if (result.remind) {
    useCare.setState({ breakDue: true })
  }
}

export const dismissBreak = () => useCare.setState({ breakDue: false })

export const helpKey = (sessionId: string, day: string) => `${sessionId}:${day}`

/** 关掉某段对话某一天的求助卡片：这一天在这段对话里不再出现 */
export const dismissHelp = (sessionId: string, day: string) => {
  const key = helpKey(sessionId, day)
  const dismissedHelp = [
    ...useCare.getState().dismissedHelp.filter((item) => item !== key),
    key,
  ].slice(-MAX_DISMISSED)
  writeLocal(HELP_KEY, JSON.stringify(dismissedHelp))
  useCare.setState({ dismissedHelp })
}

// 每开始生成一条回答，就是用户刚发了话（发送、编辑后重发、重新生成都算在用）
useChatStore.subscribe((state, previous) => {
  if (state.streaming === previous.streaming) {
    return
  }
  if (Object.keys(state.streaming).some((id) => !Object.hasOwn(previous.streaming, id))) {
    onActivity()
  }
})
