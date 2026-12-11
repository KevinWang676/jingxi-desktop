import { create } from 'zustand'
import { useBuilder } from '../../services/characters/builder/session.js'
import { useCharacters } from '../../services/characters/store.js'
import { JINGXI_ID } from '../../services/characters/types.js'
import { onChatNavigate } from '../../services/chat/store.js'
import { dayOf } from '../../services/daily/days.js'
import { diaryOwnersOf, useDiary } from '../../services/diary/store.js'
import { entriesOf, unreadOf } from '../../services/diary/types.js'
import { closeMemoryPage, useMemoryPage } from '../memory/memoryPageState.js'

/**
 * 「日记」页：占据对话区的一整页，从边栏底部进入（和「记忆」页一样）。
 * characterId 是正在看谁的日记，date 是月历上选中的那一天，month 是月历翻到的月份（YYYY-MM）。
 * 用户去了某段对话、新对话页、记忆页或「新角色」页时自动让开。
 */
type DiaryPageState = {
  open: boolean
  characterId: string
  date: string
  month: string
}

export const useDiaryPage = create<DiaryPageState>(() => ({
  open: false,
  characterId: JINGXI_ID,
  date: dayOf(Date.now()),
  month: dayOf(Date.now()).slice(0, 7),
}))

/**
 * 打开日记页。没有指定看哪一篇时：有没读的就翻到最新的那篇没读的，
 * 否则翻到上次看的那个角色最新的一篇；一篇都没有时停在今天。
 */
export const openDiaryPage = (target?: { characterId: string; date?: string }) => {
  const { records } = useDiary.getState()
  const owners = diaryOwnersOf(useCharacters.getState().characters, records).map((item) => item.id)
  const [unread] = unreadOf(records).filter((entry) => owners.includes(entry.characterId))
  const previous = useDiaryPage.getState().characterId
  const characterId =
    target?.characterId ??
    unread?.characterId ??
    (owners.includes(previous) ? previous : (owners[0] ?? JINGXI_ID))
  const date =
    target?.date ??
    (unread?.characterId === characterId ? unread.date : undefined) ??
    entriesOf(records, characterId)[0]?.date ??
    dayOf(Date.now())
  // 记忆页也占着对话区：先让它让开，免得两页叠在一起
  closeMemoryPage()
  useDiaryPage.setState({ open: true, characterId, date, month: date.slice(0, 7) })
}

export const closeDiaryPage = () => useDiaryPage.setState({ open: false })

/** 换一个角色的日记：翻到它最新的一篇 */
export const setDiaryCharacter = (characterId: string) => {
  const date = entriesOf(useDiary.getState().records, characterId)[0]?.date ?? dayOf(Date.now())
  useDiaryPage.setState({ characterId, date, month: date.slice(0, 7) })
}

export const setDiaryDate = (date: string) =>
  useDiaryPage.setState({ date, month: date.slice(0, 7) })

export const setDiaryMonth = (month: string) => useDiaryPage.setState({ month })

onChatNavigate(closeDiaryPage)

// 记忆页、「新角色」页打开时，日记页让开（否则会盖在它们上面）
useMemoryPage.subscribe((state, previous) => {
  if (state.open && !previous.open) {
    closeDiaryPage()
  }
})
useBuilder.subscribe((state, previous) => {
  if (state.view !== 'closed' && previous.view === 'closed') {
    closeDiaryPage()
  }
})
