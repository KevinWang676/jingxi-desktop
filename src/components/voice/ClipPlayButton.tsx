import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { stopSpeech } from '../../services/voice/player.js'
import { Button } from '../base/Button.js'
import { SpeakIcon } from './SpeakButton.js'
import styles from './Voice.module.css'

/** 正在放的那段录音的停止函数：同一时间只放一段 */
let stopCurrent: (() => void) | null = null

/**
 * 「听听这段录音」：放参考录音本身（整理好的 WAV），不经过声音服务，不花额度。
 * 上传时听听留下的是哪一段，填「录音里说的话」时对照着写。放的时候停掉正在进行的朗读；
 * 放完、再点一次或离开页面时停下，并释放临时的音频地址。
 */
export const ClipPlayButton = ({
  load,
}: {
  /** 取录音的字节；取不到时什么也不放 */
  load: () => Uint8Array | undefined | Promise<Uint8Array | undefined>
}) => {
  const t = useTranslate()
  const [playing, setPlaying] = useState(false)
  const stopRef = useRef<(() => void) | null>(null)
  // 取录音要一点时间：取回来时页面已经关了、或又点了一次，就不再放
  const clicks = useRef(0)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      stopRef.current?.()
    }
  }, [])

  const play = async () => {
    const click = ++clicks.current
    if (stopRef.current) {
      stopRef.current()
      return
    }
    const bytes = await Promise.resolve(load()).catch(() => undefined)
    if (!bytes || !mounted.current || click !== clicks.current) {
      return
    }
    stopCurrent?.()
    stopSpeech()
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'audio/wav' }))
    const audio = new Audio(url)
    const stop = () => {
      audio.onended = null
      audio.onerror = null
      audio.pause()
      URL.revokeObjectURL(url)
      if (stopCurrent === stop) {
        stopCurrent = null
      }
      if (stopRef.current === stop) {
        stopRef.current = null
        setPlaying(false)
      }
    }
    stopCurrent = stop
    stopRef.current = stop
    audio.onended = stop
    audio.onerror = stop
    setPlaying(true)
    audio.play().catch(stop)
  }

  return (
    <Button
      variant="outlined"
      size="m"
      className={styles.preview}
      aria-pressed={playing}
      onClick={() => void play()}
    >
      <SpeakIcon status={playing ? 'playing' : 'idle'} />
      {t(playing ? 'voicePreviewStop' : 'voiceClipPlay')}
    </Button>
  )
}
