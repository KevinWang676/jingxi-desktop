import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { updateCharacter, useCharacter } from '../../services/characters/store.js'
import { JINGXI_ID } from '../../services/characters/types.js'
import { Switch } from '../base/Switch.js'
import styles from '../settings/Settings.module.css'

/**
 * 设置 › 通用 › 日记：鲸喜写不写日记，以及日记是什么时候写的。
 * 这个开关就是鲸喜档案里的「写日记」——和别的角色在档案「设置」里的那个开关是同一个字段，只是鲸喜的默认开着。
 */
export const DiarySettings = () => {
  const t = useTranslate()
  const jingxi = useCharacter(JINGXI_ID)
  const title = t('diarySettingTitle', { name: jingxi.name })
  return (
    <div className={clsx(styles.cell, styles.row)}>
      <div className={styles.text}>
        <div className={styles.label}>{title}</div>
        <div className={styles.description}>{t('diarySettingDescription')}</div>
      </div>
      <Switch
        checked={jingxi.diary}
        ariaLabel={title}
        onChange={(diary) => updateCharacter(JINGXI_ID, { diary }, 'user')}
      />
    </div>
  )
}
