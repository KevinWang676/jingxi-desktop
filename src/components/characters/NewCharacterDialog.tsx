import clsx from 'clsx'
import { useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { importCardFile, openBuilder } from '../../services/characters/builder/session.js'
import { IconEditOutline16, IconSearchOutline16, IconUploadOutline14 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'
import styles from './NewCharacterDialog.module.css'

/**
 * 「新角色」：从三条路里选一条，选完就到对话区的「新角色」页面继续（见 builder/CharacterBuilder.tsx）。
 * - 从作品中来（首选）：输入名字，由应用查资料、写好档案；
 * - 原创角色：写一两句描述请模型起草，或者从一张空白的档案开始；
 * - 导入：鲸喜日记的角色文件，或通行的角色卡（Character Card V2 / V3 的 JSON 或 PNG），点选或拖进来。
 * 三条路最后都停在同一张确认页上，点「开始聊天」才真正创建角色。
 */
export const NewCharacterDialog = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const start = (kind: 'canon' | 'original') => {
    openBuilder(kind)
    closeMobileSider()
    onClose()
  }

  const importFile = async (file: File) => {
    setError('')
    if (await importCardFile(file)) {
      closeMobileSider()
      onClose()
    } else {
      setError(t('builderImportInvalid'))
    }
  }

  return (
    <Modal title={t('characterNew')} closable className={styles.dialog} onClose={onClose}>
      <div
        className={clsx(styles.options, dragging && styles.dragging)}
        onDragOver={(event) => {
          // 不拦下来的话，窗口会把拖进来的文件当成要打开的页面
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false)
          }
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          const file = event.dataTransfer.files[0]
          if (file) {
            void importFile(file)
          }
        }}
      >
        <button
          type="button"
          className={clsx(styles.option, styles.primary)}
          autoFocus
          onClick={() => start('canon')}
        >
          <span className={styles.optionIcon}>
            <IconSearchOutline16 />
          </span>
          <span className={styles.optionText}>
            <span className={styles.optionTitle}>{t('characterFromWork')}</span>
            <span className={styles.optionDescription}>{t('characterFromWorkDescription')}</span>
          </span>
        </button>
        <button type="button" className={styles.option} onClick={() => start('original')}>
          <span className={styles.optionIcon}>
            <IconEditOutline16 />
          </span>
          <span className={styles.optionText}>
            <span className={styles.optionTitle}>{t('characterOriginal')}</span>
            <span className={styles.optionDescription}>{t('builderOriginalOption')}</span>
          </span>
        </button>
        <button type="button" className={styles.option} onClick={() => fileRef.current?.click()}>
          <span className={styles.optionIcon}>
            <IconUploadOutline14 />
          </span>
          <span className={styles.optionText}>
            <span className={styles.optionTitle}>{t('characterImport')}</span>
            <span className={styles.optionDescription}>{t('builderImportOption')}</span>
          </span>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,.png,application/json,image/png"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) {
              void importFile(file)
            }
          }}
        />
      </div>
      {error ? (
        <div className={styles.error} role="alert">
          {error}
        </div>
      ) : null}
    </Modal>
  )
}
