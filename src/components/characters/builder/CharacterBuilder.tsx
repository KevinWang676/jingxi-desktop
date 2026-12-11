import clsx from 'clsx'
import { useEffect, useState, type ReactNode } from 'react'
import { useIsMobile } from '../../../app/viewport.js'
import { useTranslate, type TranslationKey } from '../../../i18n/index.js'
import { describeValue } from '../../../services/characters/builder/card.js'
import {
  backToInput,
  chooseCandidate,
  closeBuilder,
  draftWithoutSearch,
  retryBuilder,
  retrySearch,
  submitName,
  submitOriginal,
  switchToOriginal,
  useBuilder,
} from '../../../services/characters/builder/session.js'
import { useCharacters } from '../../../services/characters/store.js'
import { LIMITS, type Character } from '../../../services/characters/types.js'
import { useChatStore } from '../../../services/chat/store.js'
import { useSettings } from '../../../services/settings.js'
import { Button } from '../../base/Button.js'
import { IconButton } from '../../base/IconButton.js'
import { IconCloseOutline16 } from '../../base/icons.js'
import { Skeleton } from '../../base/Skeleton.js'
import { MobileHeader } from '../../session/MobileHeader.js'
import { CharacterAvatar } from '../CharacterAvatar.js'
import { BuilderReview } from './BuilderReview.js'
import { StepList } from './StepList.js'
import styles from './CharacterBuilder.module.css'

/** 等待时逐段出现的档案：按写出的顺序排列 */
const PREVIEW_FIELDS: { field: keyof Character; label: TranslationKey }[] = [
  { field: 'tagline', label: 'characterTagline' },
  { field: 'basics', label: 'cardBasics' },
  { field: 'personality', label: 'cardPersonality' },
  { field: 'speech', label: 'cardSpeech' },
  { field: 'quotes', label: 'cardQuotes' },
  { field: 'relationships', label: 'cardRelationships' },
  { field: 'background', label: 'cardBackground' },
  { field: 'world', label: 'cardWorld' },
  { field: 'timeline', label: 'cardTimeline' },
  { field: 'scene', label: 'cardScene' },
  { field: 'examples', label: 'cardExamples' },
  { field: 'greeting', label: 'cardGreeting' },
]

/** 走秒：这一轮等待已经过去多久 */
const useElapsed = (startedAt: number, running: boolean) => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) {
      return
    }
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [running])
  return Math.max(0, Math.round((now - startedAt) / 1000))
}

/** 一页的标题、说明与下面的内容 */
const Step = ({
  title,
  description,
  children,
}: {
  title: string
  description?: ReactNode
  children?: ReactNode
}) => (
  <div className={styles.step}>
    <h1 className={styles.title}>{title}</h1>
    {description ? <div className={styles.description}>{description}</div> : null}
    {children}
  </div>
)

/** 从作品中来：一个输入框。名字加上作品名最准；只写名字时，同名的角色会列出来让用户选 */
const CanonInput = () => {
  const t = useTranslate()
  const [text, setText] = useState(() => useBuilder.getState().input)
  const ready = text.trim() !== ''
  return (
    <Step title={t('builderCanonTitle')} description={t('builderCanonDescription')}>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault()
          submitName(text)
        }}
      >
        <input
          className={clsx('jx-input', styles.input)}
          value={text}
          maxLength={80}
          autoFocus
          placeholder={t('builderCanonPlaceholder')}
          aria-label={t('builderCanonTitle')}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" disabled={!ready}>
          {t('builderCanonSubmit')}
        </Button>
      </form>
      <div className={styles.hint}>{t('builderCanonHint')}</div>
      <button type="button" className={clsx('jx-link', styles.link)} onClick={switchToOriginal}>
        {t('builderToOriginal')}
      </button>
    </Step>
  )
}

/** 原创角色：名字，加上可以不写的一两句描述。写了就请模型起草，没写就从空白的档案开始 */
const OriginalInput = () => {
  const t = useTranslate()
  const [name, setName] = useState(() => useBuilder.getState().name)
  const [description, setDescription] = useState(() => useBuilder.getState().description)
  const ready = name.trim() !== ''
  return (
    <Step title={t('characterOriginal')} description={t('builderOriginalDescription')}>
      <form
        className={styles.formColumn}
        onSubmit={(event) => {
          event.preventDefault()
          submitOriginal(name, description)
        }}
      >
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('characterName')}</span>
          <input
            className={clsx('jx-input', styles.input)}
            value={name}
            maxLength={LIMITS.name}
            autoFocus
            placeholder={t('characterNamePlaceholder')}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('builderOriginalAbout')}</span>
          <textarea
            className={clsx('jx-textarea', styles.textarea)}
            value={description}
            rows={4}
            maxLength={2000}
            placeholder={t('builderOriginalPlaceholder')}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <div className={styles.actions}>
          <Button type="submit" disabled={!ready}>
            {t(description.trim() ? 'builderOriginalDraft' : 'builderOriginalBlank')}
          </Button>
        </div>
      </form>
    </Step>
  )
}

/** 还没写到的一段：标题先在，正文是几条长短不一的占位 */
const PendingSection = ({ label, widths }: { label: string; widths: string[] }) => (
  <section className={clsx(styles.previewSection, styles.pending)} aria-hidden>
    <div className={styles.previewLabel}>{label}</div>
    <div className={styles.pendingLines}>
      {widths.map((width, index) => (
        <Skeleton key={index} width={width} height={12} />
      ))}
    </div>
  </section>
)

/** 等待时最多预告接下来的这么几段：页面上是「正在写」，不是一长串空格子 */
const PENDING_SHOWN = 2
const PENDING_WIDTHS = [
  ['92%', '78%', '54%'],
  ['86%', '61%'],
]

/**
 * 正在查资料、写档案：一边是一步步的进度（查了什么、读了哪几页、写到哪一段），
 * 另一边是一页纸，档案在上面一段段出现；还没写到的下一两段先留出形状。
 */
const Working = () => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const steps = useBuilder((state) => state.steps)
  const subject = useBuilder((state) => state.subject)
  const preview = useBuilder((state) => state.preview)
  const startedAt = useBuilder((state) => state.startedAt)
  const elapsed = useElapsed(startedAt, true)
  const sections = PREVIEW_FIELDS.filter(({ field }) => field !== 'tagline').map((item) => ({
    ...item,
    text: preview ? describeValue(preview[item.field], zh) : '',
  }))
  const written = sections.filter((section) => section.text)
  // 档案按固定的顺序写：最后一段写出来的后面，就是接下来要写的
  const lastWritten = sections.findLastIndex((section) => section.text)
  const pending = sections.slice(lastWritten + 1, lastWritten + 1 + PENDING_SHOWN)
  const tagline = preview?.tagline ?? ''
  return (
    <div className={styles.working}>
      <h1 className={styles.title}>
        {subject ? t('builderWorkingTitle', { name: subject }) : t('builderWorkingIdentify')}
      </h1>
      <div className={styles.description}>
        {t('builderWorkingDescription', { seconds: elapsed })}
      </div>
      <div className={styles.workingBody}>
        <div className={styles.workingSteps}>
          <div className={styles.workingStepsList}>
            <StepList steps={steps} />
          </div>
          <div className={styles.actions}>
            <Button variant="outlined" size="m" onClick={closeBuilder}>
              {t('cancel')}
            </Button>
          </div>
        </div>
        <article className={styles.sheet} aria-label={t('builderWorkingCard')}>
          <div className={styles.sheetHead}>
            {subject ? (
              <CharacterAvatar character={{ name: subject, avatar: null }} size={52} />
            ) : (
              <Skeleton width={52} height={52} radius="50%" />
            )}
            <div className={styles.sheetIdentity}>
              {subject ? (
                <div className={styles.sheetName}>{subject}</div>
              ) : (
                <Skeleton width={96} height={18} />
              )}
              {tagline ? (
                <div className={styles.sheetTagline}>{tagline}</div>
              ) : (
                <Skeleton width="62%" height={12} />
              )}
            </div>
          </div>
          {written.map(({ field, label, text }) => (
            <section key={field} className={styles.previewSection}>
              <div className={styles.previewLabel}>{t(label)}</div>
              <div className={clsx(styles.previewText, field === 'quotes' && styles.previewKai)}>
                {text}
              </div>
            </section>
          ))}
          {pending.map(({ field, label }, index) => (
            <PendingSection
              key={field}
              label={t(label)}
              widths={PENDING_WIDTHS[index % PENDING_WIDTHS.length] ?? []}
            />
          ))}
          {written.length === 0 ? (
            <div className={styles.sheetWaiting}>{t('builderWorkingWaiting')}</div>
          ) : null}
        </article>
      </div>
    </div>
  )
}

/** 同名的角色有好几个：每个一张小卡，点一下就继续 */
const Choose = () => {
  const t = useTranslate()
  const candidates = useBuilder((state) => state.candidates)
  const input = useBuilder((state) => state.input)
  return (
    <Step title={t('builderChooseTitle')} description={t('builderChooseDescription', { input })}>
      <div className={styles.candidates}>
        {candidates.map((candidate) => (
          <button
            key={`${candidate.name}-${candidate.work}`}
            type="button"
            className={styles.candidate}
            onClick={() => chooseCandidate(candidate)}
          >
            <span className={styles.candidateName}>
              {candidate.name}
              {candidate.work || candidate.medium ? (
                <span className={styles.candidateWork}>
                  {[candidate.work, candidate.medium].filter(Boolean).join(' · ')}
                </span>
              ) : null}
            </span>
            {candidate.summary ? (
              <span className={styles.candidateSummary}>{candidate.summary}</span>
            ) : null}
          </button>
        ))}
      </div>
      <div className={styles.actions}>
        <Button variant="outlined" onClick={backToInput}>
          {t('builderChooseNone')}
        </Button>
      </div>
    </Step>
  )
}

/** 是在世的真人：说明为什么不生成，仍然可以自己写一个原创角色 */
const Declined = () => {
  const t = useTranslate()
  const declined = useBuilder((state) => state.declined)
  return (
    <Step
      title={t('builderDeclinedTitle')}
      description={t('builderDeclinedDescription', { name: declined?.name ?? '' })}
    >
      <div className={styles.actions}>
        <Button onClick={backToInput}>{t('builderDeclinedAnother')}</Button>
        <Button variant="outlined" onClick={switchToOriginal}>
          {t('builderWriteOriginal')}
        </Button>
      </div>
    </Step>
  )
}

/** 没找到这样的角色：改一下名字再找，或者按原创角色来写（名字带过去） */
const NotFound = () => {
  const t = useTranslate()
  const input = useBuilder((state) => state.input)
  return (
    <Step title={t('builderNoneTitle', { input })} description={t('builderNoneDescription')}>
      <div className={styles.actions}>
        <Button onClick={backToInput}>{t('builderNoneRetry')}</Button>
        <Button variant="outlined" onClick={switchToOriginal}>
          {t('builderWriteOriginal')}
        </Button>
      </div>
    </Step>
  )
}

/** 联网搜索用不了，或没查到资料：再试一次，或者先凭模型自己的了解起草（档案会标上「未经资料核实」） */
const NoSearch = () => {
  const t = useTranslate()
  const issue = useBuilder((state) => state.searchIssue)
  const subject = useBuilder((state) => state.subject)
  return (
    <Step
      title={t(issue === 'empty' ? 'builderNoMaterialTitle' : 'builderNoSearchTitle')}
      description={t(
        issue === 'off'
          ? 'builderNoSearchOff'
          : issue === 'empty'
            ? 'builderNoMaterialDescription'
            : 'builderNoSearchDescription',
        { name: subject }
      )}
    >
      <div className={styles.actions}>
        <Button onClick={retrySearch}>
          {t(issue === 'off' ? 'builderNoSearchEnable' : 'builderNoSearchRetry')}
        </Button>
        <Button variant="outlined" onClick={draftWithoutSearch}>
          {t('builderNoSearchDraft')}
        </Button>
      </div>
      <div className={styles.hint}>{t('builderNoSearchHint')}</div>
    </Step>
  )
}

const Failed = () => {
  const t = useTranslate()
  const error = useBuilder((state) => state.error)
  return (
    <Step title={t('builderErrorTitle')} description={error}>
      <div className={styles.actions}>
        <Button onClick={retryBuilder}>{t('retry')}</Button>
        <Button variant="outlined" onClick={backToInput}>
          {t('back')}
        </Button>
      </div>
    </Step>
  )
}

/**
 * 「新角色」页面，占据对话区：输入名字 → 确认是哪一位 → 查资料、写档案 → 确认档案 → 开始聊天。
 * 不用弹窗：等待时要看得见进度和一段段出现的档案，确认时要有地方把档案读完、改完。
 * 右上角的关闭在任何一步都能取消；切到别的角色或对话也算取消。
 */
export const CharacterBuilder = ({ siderCollapsed }: { siderCollapsed: boolean }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const view = useBuilder((state) => state.view)
  const kind = useBuilder((state) => state.kind)

  // 用户点了别的角色或对话：离开这一页，丢掉还没保存的草稿
  useEffect(() => {
    const leave = () => closeBuilder()
    const unsubscribeChat = useChatStore.subscribe((state, previous) => {
      if (state.activeId !== previous.activeId) {
        leave()
      }
    })
    const unsubscribeCharacters = useCharacters.subscribe((state, previous) => {
      if (state.selectedId !== previous.selectedId) {
        leave()
      }
    })
    return () => {
      unsubscribeChat()
      unsubscribeCharacters()
    }
  }, [])

  // Esc 取消输入的那几步；正在生成或已经写好档案时不响应，免得误触丢掉成果
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        ['canon', 'original'].includes(view)
      ) {
        closeBuilder()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [view])

  return (
    <div className={styles.container} data-view={view}>
      {isMobile ? <MobileHeader /> : null}
      <div className={styles.header}>
        <div className={clsx(styles.heading, siderCollapsed && styles.withCollapsedSider)}>
          {t('characterNew')}
          <span className={styles.headingKind}>
            {t(
              kind === 'canon'
                ? 'characterFromWork'
                : kind === 'original'
                  ? 'characterOriginal'
                  : 'builderImported'
            )}
          </span>
        </div>
        <IconButton
          size="m"
          tone="primary"
          icon={<IconCloseOutline16 />}
          tooltip={t('cancel')}
          tooltipPlacement="bottom"
          onClick={closeBuilder}
        />
      </div>
      {view === 'review' ? (
        <BuilderReview />
      ) : (
        <div className={styles.scroll}>
          {view === 'canon' ? (
            <CanonInput />
          ) : view === 'original' ? (
            <OriginalInput />
          ) : view === 'working' ? (
            <Working />
          ) : view === 'choose' ? (
            <Choose />
          ) : view === 'declined' ? (
            <Declined />
          ) : view === 'none' ? (
            <NotFound />
          ) : view === 'nosearch' ? (
            <NoSearch />
          ) : (
            <Failed />
          )}
        </div>
      )}
    </div>
  )
}
