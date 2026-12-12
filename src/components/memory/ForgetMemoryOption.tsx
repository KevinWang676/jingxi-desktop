import { useTranslate } from '../../i18n/index.js'
import { useCharacter } from '../../services/characters/store.js'
import { memoryDisplayText } from '../../services/memory/display.js'
import { Checkbox } from '../base/Checkbox.js'
import styles from './ForgetMemoryOption.module.css'

/** 列出的条目上限，其余以「等 N 条」带过 */
const SHOWN = 4

/**
 * 删除对话内容时的「一并忘掉」：列出 AI 从这里记住、此刻仍然记得的内容，由用户决定是否一并忘掉。
 * 默认不勾选——删除聊天记录和让 AI 忘记你是两件事；但要忘掉时，就在眼前、一步完成。
 */
export const ForgetMemoryOption = ({
  memories,
  checked,
  onChange,
  disabled,
}: {
  memories: string[]
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}) => {
  const t = useTranslate()
  // 界面上「忘掉」的主语是当前的角色
  const { name } = useCharacter()
  if (memories.length === 0) {
    return null
  }
  return (
    <div className={styles.option}>
      <Checkbox checked={checked} disabled={disabled} onChange={onChange}>
        {t('forgetMemoryOption', { name, count: memories.length })}
      </Checkbox>
      <ul className={styles.list}>
        {memories.slice(0, SHOWN).map((text) => (
          <li key={text} className={checked ? styles.struck : undefined}>
            {memoryDisplayText(text)}
          </li>
        ))}
        {memories.length > SHOWN ? (
          <li className={styles.more}>
            {t('forgetMemoryMore', { count: memories.length - SHOWN })}
          </li>
        ) : null}
      </ul>
    </div>
  )
}
