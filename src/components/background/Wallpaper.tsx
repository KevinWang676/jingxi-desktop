import { useEffect, useRef } from 'react'
import {
  useActiveBackgroundId,
  useBackgroundUrl,
  useWallpaper,
} from '../../services/backgrounds.js'
import { DEFAULT_FRAME, useSettings } from '../../services/settings.js'
import { frameStyle } from './BackgroundFraming.js'
import styles from './Wallpaper.module.css'

/**
 * 铺满窗口的聊天背景：图片层 + 按主题底色调节的遮罩。
 * 有背景时给 body 加上 has-wallpaper，侧边栏、消息与输入框据此切换为半透明样式。
 * hidden：日记、记忆、新角色这些页面盖住对话区时收起背景——那些页面是素底，
 * 只剩边栏透着背景会显得两边不是一个界面。
 */
export const Wallpaper = ({ hidden = false }: { hidden?: boolean }) => {
  const resolved = useActiveBackgroundId()
  // 对话读取期间沿用上一张背景，切换对话时不闪回默认背景。
  const lastId = useRef<string | null>(null)
  if (resolved !== undefined) {
    lastId.current = resolved
  }
  const id = lastId.current
  const loaded = useBackgroundUrl(id)
  const url = hidden ? null : loaded
  const dim = useSettings((state) => state.backgroundDim)
  const blur = useSettings((state) => state.backgroundBlur)
  const frame = useSettings((state) => (id === null ? undefined : state.backgroundFrames[id]))

  useEffect(() => {
    document.body.classList.toggle('has-wallpaper', url !== null)
    useWallpaper.setState({ active: url !== null })
    return () => {
      document.body.classList.remove('has-wallpaper')
      useWallpaper.setState({ active: false })
    }
  }, [url])

  if (url === null) {
    return null
  }
  return (
    <div className={styles.wallpaper} aria-hidden>
      <div
        // 换图时重新挂载，新背景淡入。
        key={url}
        className={styles.layer}
        style={{
          filter: blur > 0 ? `blur(${blur}px)` : undefined,
          // 模糊会让边缘透出底色，略微放大盖住。
          transform: blur > 0 ? `scale(${1 + blur / 200})` : undefined,
        }}
      >
        {/* 取景：用户在设置里拖动、缩放确定的显示区域，窗口比例变化时围绕同一点自适应 */}
        <div
          className={styles.image}
          style={{ backgroundImage: `url("${url}")`, ...frameStyle(frame ?? DEFAULT_FRAME) }}
        />
      </div>
      <div className={styles.scrim} style={{ opacity: dim / 100 }} />
    </div>
  )
}
