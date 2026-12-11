import clsx from 'clsx'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  CLIP_ACCEPT,
  ClipError,
  prepareClip,
  type ClipProblem,
  type PreparedClip,
} from '../../services/voice/clip.js'
import { addVoice, type VoiceMeta } from '../../services/voice/library.js'
import { Button } from '../base/Button.js'
import { Checkbox } from '../base/Checkbox.js'
import { ClipPlayButton } from './ClipPlayButton.js'
import { IconMicOutline16 } from './icons.js'
import styles from './Voice.module.css'

const PROBLEMS: Record<ClipProblem, TranslationKey> = {
  type: 'voiceClipType',
  size: 'voiceClipSize',
  long: 'voiceClipLong',
  decode: 'voiceClipDecode',
  short: 'voiceClipShort',
}

const NAME_MAX = 40
const TRANSCRIPT_MAX = 400

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false
const looksLikeAudio = (file: File | undefined) =>
  file !== undefined &&
  (file.type.startsWith('audio/') || /\.(wav|mp3|m4a|ogg|oga)$/i.test(file.name))

/**
 * 这个上传区在页面上时，拖进窗口的录音归它：在捕获阶段先拦下拖拽事件，输入框那张「拖拽上传」的
 * 遮罩就不会出现。拖到上传区上的文件、以及拖到别处的音频文件都当作录音；
 * 拖到别处的其他文件（比如要发给角色的图片）照旧交给输入框。
 */
const useClipDrop = (zone: RefObject<HTMLElement | null>, onFile: (file: File) => void) => {
  const [dragging, setDragging] = useState(false)
  const onFileRef = useRef(onFile)
  onFileRef.current = onFile
  useEffect(() => {
    let depth = 0
    const enter = (event: DragEvent) => {
      if (hasFiles(event)) {
        event.stopImmediatePropagation()
        depth += 1
        setDragging(true)
      }
    }
    const leave = (event: DragEvent) => {
      if (hasFiles(event)) {
        event.stopImmediatePropagation()
        if (--depth <= 0) {
          depth = 0
          setDragging(false)
        }
      }
    }
    const over = (event: DragEvent) => {
      if (hasFiles(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return
      }
      depth = 0
      setDragging(false)
      const file = event.dataTransfer?.files[0]
      const inZone = event.target instanceof Node && zone.current?.contains(event.target) === true
      if (file && (inZone || looksLikeAudio(file))) {
        event.preventDefault()
        event.stopImmediatePropagation()
        onFileRef.current(file)
      }
    }
    window.addEventListener('dragenter', enter, true)
    window.addEventListener('dragleave', leave, true)
    window.addEventListener('dragover', over, true)
    window.addEventListener('drop', drop, true)
    return () => {
      window.removeEventListener('dragenter', enter, true)
      window.removeEventListener('dragleave', leave, true)
      window.removeEventListener('dragover', over, true)
      window.removeEventListener('drop', drop, true)
    }
  }, [zone])
  return dragging
}

/** 秒数，保留一位小数 */
const secondsOf = (ms: number) => (ms / 1000).toFixed(1)

/**
 * 上传一段参考录音：选文件或拖进来 → 整理（去静音、留最好的 15 秒、转成 16 kHz）→ 可以先听听
 * 整理好的录音 → 起个名字、可以填上录音里说的话 → 勾选「有权使用这段声音」→ 保存进声音库。
 * 录音超过 15 秒被截短时写明留下的是哪一段，并提醒「录音里说的话」只写这一段：
 * 它随每次合成一起发给声音服务，和录音对不上时读出来反而不像。
 * 保存前必须勾选：声音属于它的主人，应用不会替用户去找或附带任何角色、演员的声音。
 */
export const VoiceUpload = ({
  defaultName,
  saveLabel,
  onSaved,
}: {
  /** 新声音名字的初始值（如「某某的声音」） */
  defaultName: string
  saveLabel: string
  onSaved: (voice: VoiceMeta) => void
}) => {
  const t = useTranslate()
  const zoneRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  /** 整理好的录音；ticket 是第几次选的文件，换了文件时正在放的旧录音随之停下 */
  const [clip, setClip] = useState<(PreparedClip & { ticket: number }) | null>(null)
  const [busy, setBusy] = useState<'processing' | 'saving' | null>(null)
  const [problem, setProblem] = useState<TranslationKey | null>(null)
  const [name, setName] = useState(defaultName)
  const [transcript, setTranscript] = useState('')
  const [consent, setConsent] = useState(false)
  /** 只认最后一次选的文件：前一个还在整理时又选了一个，前一个的结果丢掉 */
  const latest = useRef(0)

  const accept = async (file: File) => {
    const ticket = ++latest.current
    setBusy('processing')
    setProblem(null)
    setClip(null)
    try {
      const prepared = await prepareClip(file)
      if (ticket === latest.current) {
        setClip({ ...prepared, ticket })
        setConsent(false)
        // 上一段录音里说的话对不上这一段
        setTranscript('')
      }
    } catch (error) {
      if (ticket === latest.current) {
        setProblem(PROBLEMS[error instanceof ClipError ? error.reason : 'decode'])
      }
    } finally {
      if (ticket === latest.current) {
        setBusy(null)
      }
    }
  }
  const dragging = useClipDrop(zoneRef, (file) => void accept(file))

  const reset = () => {
    latest.current += 1
    setClip(null)
    setProblem(null)
    setTranscript('')
    setConsent(false)
    setName(defaultName)
  }

  const save = async () => {
    if (!clip || !consent || !name.trim() || busy) {
      return
    }
    setBusy('saving')
    setProblem(null)
    try {
      const voice = await addVoice({ name, transcript }, clip.wav)
      reset()
      onSaved(voice)
    } catch {
      setProblem('voiceSaveFailed')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className={styles.upload}>
      <button
        ref={zoneRef}
        type="button"
        className={clsx(styles.drop, dragging && styles.dropActive)}
        disabled={busy !== null}
        aria-busy={busy === 'processing'}
        onClick={() => inputRef.current?.click()}
      >
        <IconMicOutline16 />
        <span>{t(busy === 'processing' ? 'voiceUploadProcessing' : 'voiceUploadDrop')}</span>
        <span className={styles.dropFormats}>{t('voiceUploadFormats')}</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={CLIP_ACCEPT}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) {
            void accept(file)
          }
        }}
      />
      {clip ? (
        <>
          <div className={styles.ready} role="status">
            <span>
              {t('voiceUploadReady', { seconds: secondsOf(clip.durationMs) })}
              {clip.kept
                ? ` ${t('voiceUploadKept', {
                    from: secondsOf(clip.kept.fromMs),
                    to: secondsOf(clip.kept.toMs),
                  })}`
                : ''}
            </span>
            <button type="button" className="jx-link jx-link-quiet" onClick={reset}>
              {t('cancel')}
            </button>
          </div>
          <div className={styles.formActions}>
            <ClipPlayButton key={clip.ticket} load={() => clip.wav} />
          </div>
          <label className={styles.formLabel}>
            {t('voiceUploadName')}
            <input
              className="jx-input"
              value={name}
              maxLength={NAME_MAX}
              placeholder={t('voiceUploadNamePlaceholder')}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className={styles.formLabel}>
            {t('voiceTranscript')}
            <textarea
              className={clsx('jx-textarea', styles.textarea)}
              value={transcript}
              maxLength={TRANSCRIPT_MAX}
              placeholder={t('voiceTranscriptPlaceholder')}
              spellCheck={false}
              onChange={(event) => setTranscript(event.target.value)}
            />
            {clip.kept ? <span className={styles.hint}>{t('voiceTranscriptKeptHint')}</span> : null}
          </label>
          <Checkbox checked={consent} onChange={setConsent}>
            {t('voiceConsent')}
          </Checkbox>
          <div className={styles.consentWhy}>{t('voiceConsentWhy')}</div>
          <div className={styles.formActions}>
            <Button
              size="m"
              disabled={!consent || !name.trim() || busy !== null}
              onClick={() => void save()}
            >
              {saveLabel}
            </Button>
          </div>
        </>
      ) : null}
      {problem ? (
        <div className={styles.problem} role="alert">
          {t(problem)}
        </div>
      ) : null}
    </div>
  )
}
