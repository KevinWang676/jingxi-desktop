import { memo } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { DraftAttachment } from '../../services/chat/drafts.js'
import { IconCloseFill14 } from '../base/icons.js'
import { FileCard } from '../files/FileCard.js'
import { useFileView } from '../files/useFileView.js'
import styles from './ChatInput.module.css'

/** 输入框里的附件。加入时已在本机校验过，不需要上传，随消息一起发送。 */
export const DraftAttachments = memo(function DraftAttachments({
  items,
  onRemove,
}: {
  items: DraftAttachment[]
  onRemove: (id: string) => void
}) {
  if (items.length === 0) {
    return null
  }
  return (
    <div className={styles.attachments}>
      {items.map((item) => (
        <AttachmentItem key={item.id} item={item} onRemove={() => onRemove(item.id)} />
      ))}
    </div>
  )
})

/** 图片显示缩略图，其余显示文件卡片 */
const AttachmentItem = ({ item, onRemove }: { item: DraftAttachment; onRemove: () => void }) => {
  const t = useTranslate()
  const { image, url, link } = useFileView(item.file, item.file.name)
  if (item.isImage && image && url !== null) {
    const preview = url ? <img src={url} alt={item.file.name} /> : null
    return (
      <div className={styles.attachment} title={item.file.name}>
        {link ? <a {...link}>{preview}</a> : preview}
        <button type="button" className={styles.remove} aria-label={t('delete')} onClick={onRemove}>
          <IconCloseFill14 />
        </button>
      </div>
    )
  }
  return <FileCard name={item.file.name} size={item.file.size} link={link} onRemove={onRemove} />
}
