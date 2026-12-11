import clsx from 'clsx'
import { useMemo } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type { Character } from '../../services/characters/types.js'
import {
  problemMessage,
  readyVoice,
  speak,
  toggleSpeech,
  useCanSpeak,
  useSpeechProblem,
  useSpeechStatus,
  type SpeechStatus,
  type VoiceProblem,
} from '../../services/voice/player.js'
import { prepareSpeech } from '../../services/voice/prepare.js'
import { IconButton } from '../base/IconButton.js'
import { IconSpeakerOutline16 } from './icons.js'
import styles from './SpeakButton.module.css'

const LABELS: Record<Exclude<SpeechStatus, 'error'>, TranslationKey> = {
  idle: 'voiceSpeak',
  preparing: 'voicePreparing',
  queued: 'voiceQueued',
  playing: 'voicePause',
  paused: 'voiceResume',
}

/**
 * 朗读按钮的提示文字。出错时写明原因，与按钮旁边的说明一致：额度用完、全站用量到顶时
 * 说何时恢复，不建议重试（见 player.ts 的 problemMessage）。
 */
export const useSpeechLabel = (status: SpeechStatus, problem: VoiceProblem | null): string => {
  const t = useTranslate()
  if (status !== 'error') {
    return t(LABELS[status])
  }
  const message = problemMessage(problem ?? 'failed')
  return t(message.key, message.params)
}

/** 朗读按钮的样子：平时是喇叭；准备与排队时轻轻闪动；播放时换成跳动的小竖条，暂停时竖条停住 */
export const SpeakIcon = ({ status }: { status: SpeechStatus }) =>
  status === 'playing' || status === 'paused' ? (
    <span className={clsx(styles.bars, status === 'paused' && styles.paused)} aria-hidden>
      <span />
      <span />
      <span />
    </span>
  ) : (
    <IconSpeakerOutline16 />
  )

export const speakClassName = (status: SpeechStatus) =>
  clsx(
    (status === 'preparing' || status === 'queued') && styles.preparing,
    (status === 'playing' || status === 'paused') && styles.active,
    status === 'error' && styles.error
  )

/**
 * 按钮旁边的一句说明：排队时说为什么慢，读不出来时说原因。写在按钮这一行的末尾，
 * 不像轻提示那样盖在对话上；出错的标记收起时一起收起。
 */
const SpeechNote = ({ status, label }: { status: SpeechStatus; label: string }) => {
  const t = useTranslate()
  if (status === 'queued') {
    return <span className={styles.note}>{t('voiceQueuedNote')}</span>
  }
  return status === 'error' ? (
    <span className={clsx(styles.note, styles.noteError)} role="status">
      {label}
    </span>
  ) : null
}

/**
 * 一条消息的朗读按钮。点一下开始读（缺密钥时改为引导用户补上）；播放中点一下暂停，再点继续；
 * 准备中或排队中点一下取消。text 里没有可读的内容（比如只有括号里的动作）时不显示。
 * 角色没有可用的声音（或密钥停用了声音）时也不显示——每条消息下面一个点了也读不出来的喇叭只是打扰；
 * 声音在档案面板的「声音」页与设置里添加。
 * 回答还在生成时传 text 为 null：此时只在它正被自动朗读时显示，用来暂停。
 */
export const SpeakButton = ({
  speechKey,
  text,
  character,
  row = false,
}: {
  /** 这条消息在朗读里的标识：同一时间只有一条在读 */
  speechKey: string
  text: string | null
  character: Character
  /** 单独占一行（开场白下面）；否则只渲染按钮本身，放进已有的按钮行 */
  row?: boolean
}) => {
  const status = useSpeechStatus(speechKey)
  const problem = useSpeechProblem(speechKey)
  const canSpeak = useCanSpeak(character)
  const label = useSpeechLabel(status, problem)
  const { readNarration } = character.voice
  const chunks = useMemo(
    () => (text ? prepareSpeech(text, { readNarration }) : []),
    [text, readNarration]
  )
  // 正在读（或刚出错）的那条照常显示：随时可以停下，也看得到原因
  if (status === 'idle' && (!canSpeak || chunks.length === 0)) {
    return null
  }
  const button = (
    <IconButton
      icon={<SpeakIcon status={status} />}
      tooltip={label}
      tooltipPlacement="bottom"
      className={speakClassName(status)}
      aria-pressed={status === 'playing'}
      data-voice-state={status}
      onClick={() =>
        toggleSpeech(speechKey, () => {
          const voice = chunks.length > 0 ? readyVoice(character) : null
          if (voice) {
            speak(speechKey, chunks, voice)
          }
        })
      }
    />
  )
  const note = <SpeechNote status={status} label={label} />
  return row ? (
    <div className={styles.row}>
      {button}
      {note}
    </div>
  ) : (
    <>
      {button}
      {note}
    </>
  )
}
