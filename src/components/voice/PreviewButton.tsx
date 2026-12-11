import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import {
  isSpeaking,
  readyKey,
  speak,
  stopSpeechOf,
  useSpeechStatus,
} from '../../services/voice/player.js'
import { previewChunks } from '../../services/voice/prepare.js'
import { Button } from '../base/Button.js'
import { SpeakIcon, speakClassName } from './SpeakButton.js'
import styles from './Voice.module.css'

/**
 * 「试听」：用指定的声音读一两句话。读的时候按钮变成「停止」；没有鲸喜密钥时先引导用户填上。
 * 文字在点击时才取（getText），每次可以换一句。
 */
export const PreviewButton = ({
  speechKey,
  voice,
  getText,
  label,
}: {
  speechKey: string
  /** 用哪个声音、什么语速；为 null 时按钮不可用 */
  voice: { voiceId: string; speed: number } | null
  getText: () => string
  /** 无障碍名称里带上是哪个声音（列表里有好几个试听按钮时） */
  label?: string
}) => {
  const t = useTranslate()
  const status = useSpeechStatus(speechKey)
  const active = isSpeaking(status)
  const text = t(
    status === 'preparing'
      ? 'voicePreviewPreparing'
      : status === 'queued'
        ? 'voicePreviewQueued'
        : active
          ? 'voicePreviewStop'
          : 'voicePreview'
  )
  return (
    <Button
      variant="outlined"
      size="m"
      className={clsx(styles.preview, speakClassName(status))}
      disabled={!voice}
      aria-label={label ? `${text} · ${label}` : undefined}
      data-voice-state={status}
      onClick={() => {
        if (active) {
          stopSpeechOf(speechKey)
          return
        }
        if (!voice || !readyKey()) {
          return
        }
        const chunks = previewChunks(getText())
        if (chunks.length > 0) {
          speak(speechKey, chunks, voice)
        }
      }}
    >
      <SpeakIcon status={status} />
      {text}
    </Button>
  )
}
