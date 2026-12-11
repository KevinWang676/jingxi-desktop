import clsx from 'clsx'
import { useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useCharacter } from '../../services/characters/store.js'
import { JINGXI_ID, type Character } from '../../services/characters/types.js'
import { displayDate, weekdayName } from '../../services/diary/calendar.js'
import { diaryKey, useDiary } from '../../services/diary/store.js'
import type { DiaryEntry } from '../../services/diary/types.js'
import { useSettings } from '../../services/settings.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16, IconLoadingOutline16 } from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import { CharacterAvatar } from '../characters/CharacterAvatar.js'
import { DiaryCalendar } from './DiaryCalendar.js'
import { DiaryEntryView } from './DiaryEntryView.js'
import {
  closeDiaryPage,
  setDiaryCharacter,
  setDiaryDate,
  setDiaryMonth,
  useDiaryPage,
} from './diaryPageState.js'
import { moodDotStyle } from './MoodGlyph.js'
import { useDiaryEntries, useDiaryOwners, useElementWidth, useToday } from './useDiaryView.js'
import styles from './DiaryPage.module.css'

/** 窄于这个宽度时不摆月历，改成一条时间线 */
const NARROW_WIDTH = 760
/** 时间线一次显示多少篇，往下再按这个数加载 */
const TIMELINE_PAGE = 12

/** 没有日记可看时的那句话：还没写过、关掉了、这一天没写、还没到 */
const EmptyNote = ({ children, busy = false }: { children: string; busy?: boolean }) => (
  <div className={styles.empty} role="status">
    {busy ? <IconLoadingOutline16 /> : null}
    <span>{children}</span>
  </div>
)

/** 一篇都没有时说什么：鲸喜的第一篇在第一次聊完之后；别的角色从打开开关那天起；关掉了就说怎么打开 */
const noEntriesText = (character: Character, t: ReturnType<typeof useTranslate>): string =>
  !character.diary
    ? t('diaryEmptyOff', { name: character.name })
    : character.id === JINGXI_ID
      ? t('diaryEmptyJingxi', { name: character.name })
      : t('diaryEmptyCharacter', { name: character.name })

/** 时间线：窄窗口时用，最新的在最上面 */
const DiaryTimeline = ({
  entries,
  character,
  today,
  emptyText,
}: {
  entries: DiaryEntry[]
  character: Character
  today: string
  emptyText: string
}) => {
  const t = useTranslate()
  const [shown, setShown] = useState(TIMELINE_PAGE)
  if (entries.length === 0) {
    return <EmptyNote>{emptyText}</EmptyNote>
  }
  return (
    <div className={styles.timeline}>
      {entries.slice(0, shown).map((entry) => (
        <div key={entry.id} className={styles.timelineItem}>
          <span className={styles.timelineDot} style={moodDotStyle(entry.mood)} />
          <DiaryEntryView entry={entry} character={character} today={today} />
        </div>
      ))}
      {entries.length > shown ? (
        <button
          type="button"
          className={clsx(styles.link, styles.timelineMore)}
          onClick={() => setShown(shown + TIMELINE_PAGE)}
        >
          {t('diaryShowEarlier')}
        </button>
      ) : null}
    </div>
  )
}

/**
 * 「日记」页：左边是月历，写了日记的日子有一颗心情颜色的小圆点；右边是选中那一天的日记，排成本子上的一页。
 * 窗口窄的时候没有月历，日记从新到旧排成一条时间线。不止一个角色在写日记时，顶上的头像用来换着看。
 * 这一页盖在对话区上；去任何一段对话、记忆页或「新角色」页时自动让开。
 */
export const DiaryPage = ({ siderCollapsed }: { siderCollapsed: boolean }) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const pageRef = useRef<HTMLDivElement>(null)
  const width = useElementWidth(pageRef)
  const narrow = width > 0 && width < NARROW_WIDTH
  const owners = useDiaryOwners()
  const jingxi = useCharacter(JINGXI_ID)
  const { characterId, date, month } = useDiaryPage()
  const ready = useDiary((state) => state.ready)
  // 正在看的角色不在了（被删除、或关掉开关后日记也删光了）：回到第一个
  const character = owners.find((owner) => owner.id === characterId) ?? owners[0] ?? jingxi
  const entries = useDiaryEntries(character.id)
  const today = useToday()
  const writing = useDiary((state) => state.writing[diaryKey(character.id, date)] === 'write')
  const writingToday = useDiary((state) => state.writing[diaryKey(character.id, today)] === 'write')
  const entry = entries.find((item) => item.date === date)

  const dayText = writing
    ? t('diaryWriting', { name: character.name })
    : entries.length === 0
      ? noEntriesText(character, t)
      : date > today
        ? t('diaryFutureDay')
        : date === today && character.diary
          ? t('diaryTodayPending')
          : t('diaryBlankDay')

  return (
    <div ref={pageRef} className={styles.page} data-diary-layout={narrow ? 'timeline' : 'calendar'}>
      <div className={styles.header}>
        <div
          role="heading"
          className={clsx(styles.heading, siderCollapsed && styles.withCollapsedSider)}
        >
          {t('diaryTitle')}
        </div>
        {owners.length > 1 ? (
          <div className={styles.owners} role="tablist">
            {owners.map((owner) => (
              <Tooltip
                key={owner.id}
                content={t('diaryOf', { name: owner.name })}
                placement="bottom"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={owner.id === character.id}
                  aria-label={t('diaryOf', { name: owner.name })}
                  className={clsx(styles.owner, owner.id === character.id && styles.ownerActive)}
                  data-diary-owner={owner.id}
                  onClick={() => setDiaryCharacter(owner.id)}
                >
                  <CharacterAvatar character={owner} size={26} />
                </button>
              </Tooltip>
            ))}
          </div>
        ) : null}
        <IconButton
          size="m"
          tone="primary"
          icon={<IconCloseOutline16 />}
          tooltip={t('close')}
          tooltipPlacement="bottom"
          onClick={closeDiaryPage}
        />
      </div>
      <div className={styles.scroll}>
        {!ready ? null : narrow ? (
          <div className={styles.column}>
            {writingToday ? (
              <EmptyNote busy>{t('diaryWriting', { name: character.name })}</EmptyNote>
            ) : null}
            <DiaryTimeline
              entries={entries}
              character={character}
              today={today}
              emptyText={noEntriesText(character, t)}
            />
          </div>
        ) : (
          <div className={styles.spread}>
            <aside className={styles.side}>
              <DiaryCalendar
                month={month}
                selected={date}
                today={today}
                entries={entries}
                onSelect={setDiaryDate}
                onMonth={setDiaryMonth}
              />
            </aside>
            <section className={styles.main} aria-live="polite">
              {entry ? (
                <DiaryEntryView entry={entry} character={character} today={today} />
              ) : (
                <div className={styles.blank}>
                  {entries.length > 0 ? (
                    <div className={styles.blankDate}>
                      {displayDate(date, zh)} · {weekdayName(date, zh)}
                    </div>
                  ) : null}
                  <EmptyNote busy={writing}>{dayText}</EmptyNote>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}
