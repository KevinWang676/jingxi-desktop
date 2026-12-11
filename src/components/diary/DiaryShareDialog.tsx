import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { Character } from '../../services/characters/types.js'
import type { DiaryEntry } from '../../services/diary/types.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconLoadingOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { saveBlob } from '../characters/exportFile.js'
import { renderShareCard } from './shareCanvas.js'
import styles from './DiaryPage.module.css'

/**
 * 分享卡片：先把这一篇画成图片给用户看，看过之后再保存（与导出角色卡同一条保存的路）。
 * 卡片上只有这一篇日记本身，带着「AI 生成」的标记。
 */
export const DiaryShareDialog = ({
  entry,
  character,
  root,
  onClose,
}: {
  entry: DiaryEntry
  character: Character
  /** 日记页上的那一页纸：纸色、墨色与字体从它身上取 */
  root: HTMLElement
  onClose: () => void
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [card, setCard] = useState<{ blob: Blob; url: string } | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    let url: string | undefined
    void renderShareCard(entry, {
      root,
      zh,
      story: character.mode === 'story',
      labels: {
        signature: t('diarySignature', { name: character.name }),
        brand: t('diaryShareBrand'),
        aiMark: t('diaryAiMark'),
      },
    }).then(
      (blob) => {
        if (active) {
          url = URL.createObjectURL(blob)
          setCard({ blob, url })
        }
      },
      () => {
        if (active) {
          setFailed(true)
        }
      }
    )
    return () => {
      active = false
      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [entry, character.name, character.mode, root, zh, t])

  const save = () => {
    if (!card) {
      return
    }
    saveBlob(`${character.name}-${entry.date}.png`, card.blob)
    onClose()
  }

  return (
    <Modal
      title={t('diaryShare')}
      closable
      className={styles.shareDialog}
      onClose={onClose}
      footer={
        <div className={styles.confirmActions}>
          <span className={styles.shareHint}>{t('diaryShareHint')}</span>
          <Button variant="outlined" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button disabled={!card} onClick={save}>
            {t('diaryShareSave')}
          </Button>
        </div>
      }
    >
      <div className={styles.sharePreview}>
        {card ? (
          <img src={card.url} alt={t('diaryShare')} data-diary-card />
        ) : failed ? (
          <span role="alert">{t('diaryShareFailed')}</span>
        ) : (
          <IconLoadingOutline16 />
        )}
      </div>
    </Modal>
  )
}
