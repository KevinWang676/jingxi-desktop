import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { Character } from '../../services/characters/types.js'
import { startChatWith } from '../../services/chat/store.js'
import { displayDate, entryMeta } from '../../services/diary/calendar.js'
import { replyOpening } from '../../services/diary/excerpt.js'
import {
  deleteDiaryEntry,
  diaryKey,
  markDiaryRead,
  rewriteDiaryEntry,
  useDiary,
} from '../../services/diary/store.js'
import { canRewrite, MOOD_LABELS, type DiaryEntry } from '../../services/diary/types.js'
import { useSettings } from '../../services/settings.js'
import {
  readyVoice,
  speak,
  stopSpeechOf,
  toggleSpeech,
  useCanSpeak,
  useSpeechProblem,
  useSpeechStatus,
} from '../../services/voice/player.js'
import { prepareSpeech } from '../../services/voice/prepare.js'
import { Button } from '../base/Button.js'
import {
  IconEllipsisOutline16,
  IconLoadingOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import { Menu } from '../base/Menu.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { DiaryShareDialog } from './DiaryShareDialog.js'
import { useSpeechLabel } from '../voice/SpeakButton.js'
import { MoodGlyph } from './MoodGlyph.js'
import styles from './DiaryPage.module.css'

/** 朗读：用写日记的角色的声音读这一篇，和消息的朗读走同一条队列（同一时间只有一处在读） */
const SpeakAction = ({ entry, character }: { entry: DiaryEntry; character: Character }) => {
  const t = useTranslate()
  const speechKey = `diary:${entry.id}`
  const status = useSpeechStatus(speechKey)
  const canSpeak = useCanSpeak(character)
  // 出错时写明原因（额度用完时不建议重试），与消息的朗读按钮一致
  const label = useSpeechLabel(status, useSpeechProblem(speechKey))
  // 日记是一整段文字，没有需要跳过的旁白：括号里的内容也照读
  const chunks = useMemo(() => prepareSpeech(entry.body, { readNarration: true }), [entry.body])
  // 翻到别的日记、关掉日记页时停下
  useEffect(() => () => stopSpeechOf(speechKey), [speechKey])
  // 没有可用的声音（或在浏览器里调试）、没有可读的内容时不显示，与消息的朗读按钮一致
  if (chunks.length === 0 || (status === 'idle' && !canSpeak)) {
    return null
  }
  return (
    <button
      type="button"
      className={clsx(styles.action, status !== 'idle' && styles.actionActive)}
      data-voice-state={status}
      aria-pressed={status === 'playing'}
      onClick={() =>
        toggleSpeech(speechKey, () => {
          // 缺密钥或声音时，这里会请界面引导用户补上（与消息的朗读一样）
          const voice = readyVoice(character)
          if (voice) {
            speak(speechKey, chunks, voice)
          }
        })
      }
    >
      {status === 'idle' ? t('diarySpeak') : label}
    </button>
  )
}

/**
 * 一篇日记，排成本子上的一页：汉字数字的日期、星期、天气、节气或节日、小字的农历，
 * 楷体的正文，心情的小图形，末尾是写日记的角色的署名。
 * 纸的下沿只有一件主要的事：「回应这篇」，回到对话里接着聊；有声音时多一个「朗读」。
 * 分享、重写、删除不常用，收在「⋯」里。
 */
export const DiaryEntryView = ({
  entry,
  character,
  today,
}: {
  entry: DiaryEntry
  character: Character
  /** 此刻所在的那一天：「回应这篇」据此说「昨天的日记」还是具体日期 */
  today: string
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const rewriting = useDiary(
    (state) => state.writing[diaryKey(entry.characterId, entry.date)] === 'rewrite'
  )
  const [panel, setPanel] = useState<'share' | 'delete' | null>(null)
  const paperRef = useRef<HTMLElement>(null)

  // 这一篇展示出来了，就算读过
  useEffect(() => {
    if (entry.readAt === undefined) {
      markDiaryRead(entry.characterId, entry.date)
    }
  }, [entry.characterId, entry.date, entry.readAt])
  // 换了一篇：收起上一篇展开的东西
  useEffect(() => setPanel(null), [entry.id])

  const { meta: parts, lunar } = entryMeta(entry, { zh, story: character.mode === 'story' })
  const meta = parts.join(' · ')

  const reply = () => {
    if (startChatWith(character.id, replyOpening(entry, today, zh))) {
      // 日记页让开之后，光标落在输入框里：直接就能接着写
      setTimeout(() => document.querySelector<HTMLTextAreaElement>('main textarea')?.focus(), 0)
    }
  }

  const rewrite = async () => {
    const result = await rewriteDiaryEntry(entry.characterId, entry.date)
    if (result !== 'done') {
      showToast({
        key: result === 'capped' ? 'diaryRewriteCapped' : 'diaryRewriteFailed',
        type: 'error',
      })
    }
  }

  return (
    <article
      ref={paperRef}
      // jx-light：纸上的控件按浅色排，深色主题里也一样
      className={clsx('jx-light', styles.paper, rewriting && styles.paperBusy)}
      data-diary-entry={entry.date}
    >
      <header className={styles.paperHead}>
        <div className={styles.dateRow}>
          <h2 className={styles.date}>{displayDate(entry.date, zh)}</h2>
          <span className={styles.mood}>
            <MoodGlyph mood={entry.mood} size={20} />
            {MOOD_LABELS[entry.mood][zh ? 'zh' : 'en']}
          </span>
        </div>
        <div className={styles.meta}>
          <span>{meta}</span>
          {lunar ? <span className={styles.lunar}>{lunar}</span> : null}
        </div>
      </header>
      {entry.title ? <h3 className={styles.title}>{entry.title}</h3> : null}
      <div className={styles.text}>
        {entry.body.split('\n').map((paragraph, index) => (
          // 段落只按顺序排列，内容不会重排
          <p key={index}>{paragraph}</p>
        ))}
      </div>
      <div className={styles.signature}>{t('diarySignature', { name: character.name })}</div>
      <footer className={styles.actions}>
        <button type="button" className={clsx(styles.action, styles.actionMain)} onClick={reply}>
          {t('diaryReply')}
        </button>
        <SpeakAction entry={entry} character={character} />
        {rewriting ? (
          <span className={styles.working} role="status">
            <IconLoadingOutline16 />
            {t('diaryRewriting')}
          </span>
        ) : null}
        <span className={styles.more}>
          <Menu
            options={[
              {
                key: 'share',
                label: t('diaryShare'),
                icon: <IconUploadOutline14 />,
                onSelect: () => setPanel('share'),
              },
              // 每篇最多重写两次；用完了就不再出现
              ...(canRewrite(entry)
                ? [
                    {
                      key: 'rewrite',
                      label: t('diaryRewrite'),
                      icon: <IconRefreshOutline16 />,
                      onSelect: () => void rewrite(),
                    },
                  ]
                : []),
              {
                key: 'delete',
                label: t('delete'),
                icon: <IconTrashOutline16 />,
                danger: true,
                onSelect: () => setPanel('delete'),
              },
            ]}
          >
            {({ open, toggle }) => (
              <button
                type="button"
                className={styles.action}
                aria-label={t('more')}
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={rewriting}
                onClick={toggle}
              >
                <IconEllipsisOutline16 />
              </button>
            )}
          </Menu>
        </span>
      </footer>
      {panel === 'share' && paperRef.current ? (
        <DiaryShareDialog
          entry={entry}
          character={character}
          root={paperRef.current}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel === 'delete' ? (
        <Modal
          title={t('diaryDeleteTitle')}
          onClose={() => setPanel(null)}
          footer={
            <div className={styles.confirmActions}>
              <Button variant="outlined" autoFocus onClick={() => setPanel(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setPanel(null)
                  deleteDiaryEntry(entry.characterId, entry.date)
                }}
              >
                {t('delete')}
              </Button>
            </div>
          }
        >
          {t('diaryDeleteDescription', { date: displayDate(entry.date, zh) })}
        </Modal>
      ) : null}
    </article>
  )
}
