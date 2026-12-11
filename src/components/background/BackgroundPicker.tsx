import clsx from 'clsx'
import { useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  addBackground,
  BACKGROUND_ACCEPT,
  removeBackground,
  useBackgroundUrl,
  useBackgrounds,
} from '../../services/backgrounds.js'
import { inheritedBackgroundId } from '../../services/backgroundResolve.js'
import { DEFAULT_FRAME, useSettings } from '../../services/settings.js'
import { BackgroundFraming, frameStyle } from './BackgroundFraming.js'
import {
  IconCheckOutline16,
  IconCloseFill14,
  IconCropOutline16,
  IconLoadingOutline16,
  IconPlusOutline16,
} from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import styles from './BackgroundPicker.module.css'

/** 背景取值：图库中的 ID；null 为不使用背景；undefined 为跟随默认背景（仅对话可选）。 */
export type BackgroundValue = string | null | undefined

const Tile = ({
  selected,
  label,
  imageId,
  placeholder,
  onSelect,
  onRemove,
  onFrame,
}: {
  selected: boolean
  label: string
  imageId?: string | null
  placeholder?: string
  onSelect: () => void
  onRemove?: () => void
  onFrame?: () => void
}) => {
  const t = useTranslate()
  const url = useBackgroundUrl(imageId ?? null)
  const frame = useSettings((state) => (imageId ? state.backgroundFrames[imageId] : undefined))
  return (
    <div className={styles.cell}>
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-label={label}
        className={clsx(styles.tile, selected && styles.selected)}
        onClick={onSelect}
      >
        {url ? (
          <img
            className={styles.thumbnail}
            src={url}
            alt=""
            draggable={false}
            style={frameStyle(frame ?? DEFAULT_FRAME)}
          />
        ) : null}
        {placeholder ? (
          <span className={clsx(styles.caption, url && styles.captionOnImage)}>{placeholder}</span>
        ) : null}
        {selected ? (
          <span className={styles.check}>
            <IconCheckOutline16 />
          </span>
        ) : null}
      </button>
      {onFrame ? (
        <button
          type="button"
          className={clsx(styles.remove, styles.frame)}
          aria-label={t('backgroundFrameAdjust')}
          title={t('backgroundFrameAdjust')}
          onClick={onFrame}
        >
          <IconCropOutline16 />
        </button>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className={styles.remove}
          aria-label={t('backgroundRemove')}
          onClick={onRemove}
        >
          <IconCloseFill14 />
        </button>
      ) : null}
    </div>
  )
}

/**
 * 背景选择：不使用背景、图库中的图片，以及添加图片；对话内多一项「跟随默认」。
 * 新添加的图片立即选中。
 */
export const BackgroundPicker = ({
  value,
  allowInherit = false,
  label,
  onChange,
  characterDefault,
}: {
  value: BackgroundValue
  allowInherit?: boolean
  label: string
  onChange: (value: BackgroundValue) => void
  /**
   * 对话里选背景时，这段对话的角色：可以把选中的图片设为它的默认背景（和它的新对话都从这张开始），或取消。
   * id 是它现在的默认背景。
   */
  characterDefault?: {
    name: string
    id: string | undefined
    onChange: (id: string | null) => void
  }
}) => {
  const t = useTranslate()
  const ids = useBackgrounds((state) => state.ids)
  const fallback = useSettings((state) => state.background)
  const inputRef = useRef<HTMLInputElement>(null)
  const [adding, setAdding] = useState(false)
  const [framing, setFraming] = useState<string | null>(null)
  // 指定的图片已从图库删除时，按实际生效的选项显示。
  const current =
    typeof value === 'string' && !ids.includes(value) ? (allowInherit ? undefined : null) : value
  // 角色的默认背景（图片还在图库里才算数）；「跟随默认」实际显示的是它，没有时才是全局默认
  const characterId =
    characterDefault?.id !== undefined && ids.includes(characterDefault.id)
      ? characterDefault.id
      : null
  const inherited = inheritedBackgroundId(characterId, fallback, ids)
  /** 这段对话此刻显示的图片：自己选的，或跟随默认得到的 */
  const shown = current === undefined ? inherited : current

  const add = async (files: File[]) => {
    if (files.length === 0 || adding) {
      return
    }
    setAdding(true)
    try {
      let last: string | undefined
      for (const file of files) {
        const result = await addBackground(file)
        if ('error' in result) {
          showToast({ key: result.error, type: 'error' })
          break
        }
        last = result.id
      }
      if (last) {
        onChange(last)
        // 新图片先让用户确定取景：哪一部分留在画面里由用户决定，而不是自动居中裁切。
        setFraming(last)
      }
    } finally {
      setAdding(false)
    }
  }

  return (
    <div role="radiogroup" aria-label={label} className={styles.grid}>
      {allowInherit ? (
        <Tile
          selected={current === undefined}
          label={t('backgroundInherit')}
          imageId={inherited}
          placeholder={t('backgroundInherit')}
          onSelect={() => onChange(undefined)}
        />
      ) : null}
      <Tile
        selected={current === null}
        label={t('backgroundNone')}
        placeholder={t('backgroundNone')}
        onSelect={() => onChange(null)}
      />
      {ids.map((id, index) => (
        <Tile
          key={id}
          selected={current === id}
          label={t('backgroundImageLabel', { index: index + 1 })}
          imageId={id}
          onSelect={() => onChange(id)}
          onFrame={() => setFraming(id)}
          onRemove={() => {
            void removeBackground(id).then((removed) => {
              if (!removed) {
                showToast({ key: 'backgroundRemoveFailed', type: 'error' })
              } else if (value === id) {
                onChange(allowInherit ? undefined : null)
              }
            })
          }}
        />
      ))}
      <div className={styles.cell}>
        <button
          type="button"
          className={clsx(styles.tile, styles.add)}
          aria-busy={adding}
          disabled={adding}
          onClick={() => inputRef.current?.click()}
        >
          {adding ? (
            <span className={styles.spinner}>
              <IconLoadingOutline16 />
            </span>
          ) : (
            <IconPlusOutline16 />
          )}
          <span className={styles.caption}>{t('backgroundAdd')}</span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={BACKGROUND_ACCEPT}
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            void add(files)
          }}
        />
      </div>
      {characterDefault && (characterId !== null || typeof shown === 'string') ? (
        <div className={styles.characterDefault}>
          {characterId !== null && shown === characterId ? (
            <span>{t('characterBackgroundNote', { name: characterDefault.name })}</span>
          ) : null}
          {typeof shown === 'string' && shown !== characterId ? (
            <button
              type="button"
              className="jx-link"
              onClick={() => characterDefault.onChange(shown)}
            >
              {t('characterBackgroundSet', { name: characterDefault.name })}
            </button>
          ) : null}
          {characterId !== null ? (
            <button
              type="button"
              className="jx-link jx-link-quiet"
              onClick={() => characterDefault.onChange(null)}
            >
              {t('characterBackgroundClear')}
            </button>
          ) : null}
        </div>
      ) : null}
      {framing !== null && ids.includes(framing) ? (
        <BackgroundFraming key={framing} id={framing} onClose={() => setFraming(null)} />
      ) : null}
    </div>
  )
}
