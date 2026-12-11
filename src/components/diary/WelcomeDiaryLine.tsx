import { useTranslate } from '../../i18n/index.js'
import type { Character } from '../../services/characters/types.js'
import { teaserOf } from '../../services/diary/excerpt.js'
import { openDiaryPage } from './diaryPageState.js'
import { useUnreadDiary } from './useDiaryView.js'
import styles from './WelcomeDiaryLine.module.css'

/**
 * 欢迎页问候语下面的一行：这个角色最新一篇还没读的日记里的一句话，点开就是那一篇。
 * 读过之后这一行就不在了——它只是告诉用户「昨夜写了点东西」，不催，也不重复。
 */
export const WelcomeDiaryLine = ({ character }: { character: Character }) => {
  const t = useTranslate()
  const entry = useUnreadDiary(character.id)
  if (!entry) {
    return null
  }
  return (
    <button
      type="button"
      className={styles.line}
      data-diary-teaser={entry.date}
      onClick={() => openDiaryPage({ characterId: entry.characterId, date: entry.date })}
    >
      <span className={styles.quote}>「{teaserOf(entry)}」</span>
      <span className={styles.more}>{t('diaryWelcomeRead', { name: character.name })}</span>
    </button>
  )
}
