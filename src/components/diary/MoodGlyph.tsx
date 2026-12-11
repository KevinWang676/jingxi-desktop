import { MOOD_GLYPHS, moodColorVar } from '../../services/diary/moods.js'
import type { Mood } from '../../services/diary/types.js'
import './moods.css'

/** 心情的小图形：线条画，颜色取这种心情的颜色变量 */
export const MoodGlyph = ({
  mood,
  size = 18,
  className,
}: {
  mood: Mood
  size?: number
  className?: string
}) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke={`var(${moodColorVar(mood)})`}
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d={MOOD_GLYPHS[mood]} />
  </svg>
)

/** 月历与时间线上的心情圆点 */
export const moodDotStyle = (mood: Mood) => ({ backgroundColor: `var(${moodColorVar(mood)})` })
