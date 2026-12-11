import { useTranslate } from '../../i18n/index.js'
import { useCharacter } from '../../services/characters/store.js'
import { dismissMemoryIntro, useMemory } from '../../services/memory/store.js'
import { IconCloseOutline16, IconSparkleOutline14 } from '../base/icons.js'
import { openMemoryPage } from './memoryPageState.js'
import styles from './MemoryIntroNote.module.css'

/**
 * 第一次记住了东西之后，在输入框上方出现一次的提示：「鲸喜记住了 3 件事 · 随时能看到和修改」。
 * 点它打开「记忆」页。只出现这一次——它的用处是让用户知道：记忆看得见，而且是自己的。
 */
export const MemoryIntroNote = () => {
  const t = useTranslate()
  const intro = useMemory((state) => state.intro)
  const character = useCharacter(intro?.characterId)
  if (!intro) {
    return null
  }
  return (
    <div className={styles.note} role="status">
      <button
        type="button"
        className={styles.main}
        onClick={() => openMemoryPage(intro.characterId)}
      >
        <IconSparkleOutline14 />
        <span>{t('memoryIntro', { name: character.name, count: intro.count })}</span>
        <span className={styles.link}>{t('memoryIntroLink')}</span>
      </button>
      <button
        type="button"
        className={styles.close}
        aria-label={t('close')}
        onClick={dismissMemoryIntro}
      >
        <IconCloseOutline16 />
      </button>
    </div>
  )
}
