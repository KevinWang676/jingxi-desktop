import clsx from 'clsx'
import type { AnchorHTMLAttributes } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatSize, getExtension } from '../../services/attachments.js'
import { IconCloseFill14 } from '../base/icons.js'
import { FileIcon } from './FileIcon.js'
import styles from './FileCard.module.css'

/**
 * 文件卡片：图标 + 文件名 + 「扩展名 大小」。有本机原件时可点击打开；输入框里可移除。
 */
export const FileCard = ({
  name,
  size,
  onRemove,
  link,
}: {
  name: string
  size: number
  onRemove?: () => void
  link?: AnchorHTMLAttributes<HTMLAnchorElement>
}) => {
  const t = useTranslate()
  const ext = getExtension(name)
  return (
    <div
      className={clsx(styles.card, onRemove && styles.editable, link && styles.clickable)}
      title={name}
    >
      <div className={styles.icon}>
        <FileIcon ext={ext} />
      </div>
      <div className={styles.content}>
        <div className={styles.caption}>{name}</div>
        <div className={styles.subCaption}>{[ext, formatSize(size)].filter(Boolean).join(' ')}</div>
      </div>
      {link && <a {...link} aria-label={name} />}
      {onRemove ? (
        <button
          type="button"
          className={styles.remove}
          aria-label={t('delete')}
          onClick={(event) => {
            event.stopPropagation()
            onRemove()
          }}
        >
          <IconCloseFill14 />
        </button>
      ) : null}
    </div>
  )
}
