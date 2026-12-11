import clsx from 'clsx'
import { useMemo } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { displayMonth, monthGrid, shiftMonth } from '../../services/diary/calendar.js'
import type { DiaryEntry } from '../../services/diary/types.js'
import { useSettings } from '../../services/settings.js'
import { IconButton } from '../base/IconButton.js'
import { IconChevronLeft14, IconChevronRight14 } from './icons.js'
import { moodDotStyle } from './MoodGlyph.js'
import styles from './DiaryPage.module.css'

/**
 * 月历：写了日记的日子下面有一颗心情颜色的小圆点（还没读的多一圈金色）。
 * 点哪一天就看哪一天；左右的箭头翻月。一周从周一开始。
 */
export const DiaryCalendar = ({
  month,
  selected,
  today,
  entries,
  onSelect,
  onMonth,
}: {
  /** 'YYYY-MM' */
  month: string
  selected: string
  today: string
  entries: DiaryEntry[]
  onSelect: (date: string) => void
  onMonth: (month: string) => void
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const byDate = useMemo(() => new Map(entries.map((entry) => [entry.date, entry])), [entries])
  const cells = useMemo(() => monthGrid(month), [month])
  const [year, index] = month.split('-').map(Number)
  const count = entries.filter((entry) => entry.date.startsWith(month)).length
  const thisMonth = today.slice(0, 7)
  return (
    <div className={styles.calendar}>
      <div className={styles.calendarHead}>
        <IconButton
          icon={<IconChevronLeft14 />}
          tooltip={t('diaryPrevMonth')}
          tooltipPlacement="bottom"
          onClick={() => onMonth(shiftMonth(month, -1))}
        />
        <div className={styles.calendarMonth} aria-live="polite">
          {displayMonth(year, index, zh)}
        </div>
        <IconButton
          icon={<IconChevronRight14 />}
          tooltip={t('diaryNextMonth')}
          tooltipPlacement="bottom"
          // 未来的月份没有日记可看
          disabled={month >= thisMonth}
          onClick={() => onMonth(shiftMonth(month, 1))}
        />
      </div>
      <div className={styles.weekdays} aria-hidden>
        {t('diaryWeekdays')
          .split(',')
          .map((name) => (
            <span key={name}>{name}</span>
          ))}
      </div>
      <div className={styles.days} role="grid">
        {cells.map((date, cell) => {
          if (date === null) {
            // 月初之前、月末之后的空格
            return <span key={`blank-${cell}`} />
          }
          const entry = byDate.get(date)
          return (
            <button
              key={date}
              type="button"
              role="gridcell"
              className={clsx(
                styles.day,
                date === selected && styles.daySelected,
                date === today && styles.dayToday,
                date > today && styles.dayFuture
              )}
              aria-selected={date === selected}
              data-diary-day={date}
              data-diary-mood={entry?.mood}
              disabled={date > today}
              onClick={() => onSelect(date)}
            >
              <span>{Number(date.slice(8))}</span>
              {entry ? (
                <span
                  className={clsx(styles.dayDot, entry.readAt === undefined && styles.dayDotUnread)}
                  style={moodDotStyle(entry.mood)}
                />
              ) : (
                <span className={styles.dayDot} />
              )}
            </button>
          )
        })}
      </div>
      <div className={styles.calendarFoot}>
        <span>{count > 0 ? t('diaryMonthCount', { count }) : t('diaryMonthNone')}</span>
        {month !== thisMonth ? (
          <button type="button" className={styles.link} onClick={() => onSelect(today)}>
            {t('diaryBackToday')}
          </button>
        ) : null}
      </div>
    </div>
  )
}
