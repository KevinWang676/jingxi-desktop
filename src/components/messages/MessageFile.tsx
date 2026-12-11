import clsx from 'clsx'
import { useState } from 'react'
import type { FileAttachment } from '../../services/chat/types.js'
import { IconPhotoErrorFill20 } from '../base/icons.js'
import { FileCard } from '../files/FileCard.js'
import { useFileView } from '../files/useFileView.js'
import styles from './MessageFile.module.css'

/**
 * 消息里的附件：图片显示缩略图（纯图片 120×120，与文件混排时 64×64），点击打开原图；
 * 其余显示文件卡片。导入的附件若本机没有原件，只显示文件信息。
 */
export const MessageFile = ({ file }: { file: FileAttachment }) => {
  const { image, url, link } = useFileView(file.id, file.name)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  if (image && url !== null) {
    const preview = url ? (
      failedUrl === url ? (
        <span className={styles.failedIcon} role="img" aria-label={file.name}>
          <IconPhotoErrorFill20 />
        </span>
      ) : (
        <img src={url} alt={file.name} onError={() => setFailedUrl(url)} />
      )
    ) : null
    return link ? (
      <a className={clsx(styles.image, styles.imageThumb)} {...link} title={file.name}>
        {preview}
      </a>
    ) : (
      // 原件还没加载出来（极短暂）
      <div className={styles.image} />
    )
  }

  return <FileCard name={file.name} size={file.size} link={link} />
}
