import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useBackgroundUrl } from '../../services/backgrounds.js'
import {
  BACKGROUND_ZOOM_MAX,
  DEFAULT_FRAME,
  setBackgroundFrame,
  useSettings,
  type BackgroundFrame,
} from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Slider } from '../base/Slider.js'
import styles from './BackgroundFraming.module.css'

/** 图片层的样式：铺满容器后按取景平移，再围绕同一点放大。预览与实际背景共用。 */
export const frameStyle = ({ x, y, zoom }: BackgroundFrame): CSSProperties => {
  const position = `${x * 100}% ${y * 100}%`
  return {
    objectPosition: position,
    backgroundPosition: position,
    transformOrigin: position,
    transform: zoom > 1 ? `scale(${zoom})` : undefined,
  }
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * 调整背景取景：在按当前窗口比例显示的预览里拖动、缩放图片，决定哪一部分留在画面中。
 * 只记录位置与缩放，不裁掉原图，之后可以随时重新调整。
 */
export const BackgroundFraming = ({ id, onClose }: { id: string; onClose: () => void }) => {
  const t = useTranslate()
  const url = useBackgroundUrl(id)
  const dim = useSettings((state) => state.backgroundDim)
  const blur = useSettings((state) => state.backgroundBlur)
  const [frame, setFrame] = useState<BackgroundFrame>(
    () => useSettings.getState().backgroundFrames[id] ?? DEFAULT_FRAME
  )
  const stageRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  // 预览与窗口同比例，侧边栏的示意宽度也按窗口换算。
  const [viewport] = useState(() => ({
    ratio: clamp(window.innerWidth / window.innerHeight, 0.5, 2.6),
    // 角色栏 64px 加对话列表 240px
    sider: clamp(304 / window.innerWidth, 0, 0.45),
    hasSider: window.innerWidth >= 768,
  }))

  /** 图片在当前缩放下超出预览框的像素数：可拖动的范围 */
  const overflow = (zoom: number) => {
    const stage = stageRef.current
    const image = imageRef.current
    if (!stage || !image || !image.naturalWidth || !image.naturalHeight) {
      return { x: 0, y: 0 }
    }
    const { width, height } = stage.getBoundingClientRect()
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight) * zoom
    return {
      x: Math.max(0, image.naturalWidth * scale - width),
      y: Math.max(0, image.naturalHeight * scale - height),
    }
  }

  const moveBy = (dx: number, dy: number) =>
    setFrame((current) => {
      const range = overflow(current.zoom)
      return {
        ...current,
        x: range.x > 0.5 ? clamp(current.x - dx / range.x, 0, 1) : current.x,
        y: range.y > 0.5 ? clamp(current.y - dy / range.y, 0, 1) : current.y,
      }
    })

  // 滚轮缩放需要阻止页面滚动，React 的 onWheel 是被动监听，这里手动绑定。
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) {
      return
    }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      setFrame((current) => ({
        ...current,
        zoom: clamp(current.zoom * Math.exp(-event.deltaY * 0.0015), 1, BACKGROUND_ZOOM_MAX),
      }))
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [url])

  const save = () => {
    setBackgroundFrame(id, frame)
    onClose()
  }

  return (
    <Modal
      title={t('backgroundFrameTitle')}
      closable
      className={styles.dialog}
      onClose={onClose}
      footer={
        <div className={styles.footer}>
          <Button variant="quiet" onClick={() => setFrame(DEFAULT_FRAME)}>
            {t('backgroundFrameReset')}
          </Button>
          <span className={styles.spacer} />
          <Button variant="outlined" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button onClick={save}>{t('done')}</Button>
        </div>
      }
    >
      <div className={styles.hint}>{t('backgroundFrameHint')}</div>
      <div
        ref={stageRef}
        className={styles.stage}
        style={{
          aspectRatio: String(viewport.ratio),
          // 竖长的窗口比例下按高度上限反推宽度，预览保持比例且按钮始终留在弹窗内。
          width: `min(100%, calc(min(52vh, 460px) * ${viewport.ratio}))`,
        }}
        role="application"
        aria-label={t('backgroundFrameTitle')}
        tabIndex={0}
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return
          }
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
        }}
        onPointerMove={(event) => {
          const current = drag.current
          if (current?.pointerId !== event.pointerId) {
            return
          }
          moveBy(event.clientX - current.x, event.clientY - current.y)
          drag.current = { ...current, x: event.clientX, y: event.clientY }
        }}
        onPointerUp={() => {
          drag.current = null
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 40 : 10
          const moves: Record<string, [number, number]> = {
            ArrowLeft: [step, 0],
            ArrowRight: [-step, 0],
            ArrowUp: [0, step],
            ArrowDown: [0, -step],
          }
          const move = moves[event.key]
          if (move) {
            event.preventDefault()
            moveBy(move[0], move[1])
          }
        }}
      >
        {url ? (
          <div
            className={styles.blurLayer}
            style={{
              filter: blur > 0 ? `blur(${blur / 3}px)` : undefined,
              transform: blur > 0 ? `scale(${1 + blur / 200})` : undefined,
            }}
          >
            <img
              ref={imageRef}
              className={styles.image}
              src={url}
              alt=""
              draggable={false}
              style={frameStyle(frame)}
              // 图片解码后才知道原始尺寸，重新渲染一次让拖动范围生效。
              onLoad={() => setFrame((current) => ({ ...current }))}
            />
          </div>
        ) : null}
        <div className={styles.scrim} style={{ opacity: dim / 100 }} />
        {/* 界面示意：侧边栏、两条消息与输入框，帮助判断主体会不会被挡住 */}
        <div className={styles.mock} aria-hidden>
          {viewport.hasSider ? (
            <div className={styles.mockSider} style={{ width: `${viewport.sider * 100}%` }} />
          ) : null}
          <div className={styles.mockMain}>
            <div className={styles.mockUser} />
            <div className={styles.mockReply} />
            <div className={styles.mockInput} />
          </div>
        </div>
      </div>
      <label className={styles.zoom}>
        <span>{t('backgroundFrameZoom')}</span>
        <Slider
          min={100}
          max={BACKGROUND_ZOOM_MAX * 100}
          step={1}
          value={Math.round(frame.zoom * 100)}
          aria-valuetext={`${Math.round(frame.zoom * 100)}%`}
          onChange={(event) =>
            setFrame((current) => ({ ...current, zoom: Number(event.target.value) / 100 }))
          }
        />
        <span className={styles.zoomValue}>{Math.round(frame.zoom * 100)}%</span>
      </label>
    </Modal>
  )
}
