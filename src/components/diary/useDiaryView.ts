import { useEffect, useMemo, useState, type RefObject } from 'react'
import { useCharacters } from '../../services/characters/store.js'
import type { Character } from '../../services/characters/types.js'
import { dayOf, nextBoundary } from '../../services/daily/days.js'
import { diaryOwnersOf, useDiary } from '../../services/diary/store.js'
import { entriesOf, unreadOf, type DiaryEntry } from '../../services/diary/types.js'

/** 日记页上可以翻看的角色：正在写日记的，加上以前写过、还留着日记的；鲸喜在前 */
export const useDiaryOwners = (): Character[] => {
  const records = useDiary((state) => state.records)
  const characters = useCharacters((state) => state.characters)
  return useMemo(() => diaryOwnersOf(characters, records), [characters, records])
}

/** 最新的一篇没读过的日记（只算还在的角色）；没有时为 undefined */
export const useUnreadDiary = (characterId?: string): DiaryEntry | undefined => {
  const records = useDiary((state) => state.records)
  const owners = useDiaryOwners()
  return useMemo(() => {
    const ids = new Set(owners.map((owner) => owner.id))
    return unreadOf(records).find(
      (entry) =>
        ids.has(entry.characterId) &&
        (characterId === undefined || entry.characterId === characterId)
    )
  }, [records, owners, characterId])
}

/** 一个角色的全部日记，新的在前 */
export const useDiaryEntries = (characterId: string): DiaryEntry[] => {
  const records = useDiary((state) => state.records)
  return useMemo(() => entriesOf(records, characterId), [records, characterId])
}

/** 此刻所在的那一天（按凌晨 4 点的日界）；过了 4 点自动换成新的一天 */
export const useToday = (): string => {
  const [today, setToday] = useState(() => dayOf(Date.now()))
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const arm = () => {
      clearTimeout(timer)
      const now = Date.now()
      setToday(dayOf(now))
      // 定时器最长只等一小时：电脑休眠后醒来也不会停在昨天
      timer = setTimeout(arm, Math.min(nextBoundary(now) - now + 1000, 60 * 60_000))
    }
    arm()
    window.addEventListener('focus', arm)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', arm)
    }
  }, [])
  return today
}

/** 元素此刻的宽度：日记页据此在「月历 + 一页」与「时间线」两种排法之间切换 */
export const useElementWidth = (ref: RefObject<HTMLElement>): number => {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    setWidth(element.clientWidth)
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}
