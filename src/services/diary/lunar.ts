/**
 * 农历、节气与传统节日，只做纯计算，不依赖任何库，也不联网。
 * 覆盖 2024–2040 年：农历用年表（每年春节的公历日期、各月大小、闰月），节气用日期表。
 * 不用运行环境自带的农历换算——它在朔恰好落在午夜前后的年份（2027、2030 年春节）会差一天；
 * 这里的年表取自通行的农历数据（与紫金山天文台发布的日期一致），测试里逐年核对了春节。
 * 超出范围的日期返回 undefined：日记里就不写农历，不去猜。
 */

/** 农历年 → [春节的公历月日（MMDD）、各月大小（1 为 30 天，含闰月，按先后顺序）、闰几月（0 为没有）] */
const YEARS: Record<number, readonly [number, string, number]> = {
  2023: [122, '0100110110101', 2],
  2024: [210, '010010110110', 0],
  2025: [129, '1010010101110', 6],
  2026: [217, '101001001110', 0],
  2027: [206, '110100100110', 0],
  2028: [126, '1110100100110', 5],
  2029: [213, '110101010011', 0],
  2030: [203, '010110101010', 0],
  2031: [123, '0110101101010', 3],
  2032: [211, '100101101101', 0],
  2033: [131, '0100101011101', 11],
  2034: [219, '010010101101', 0],
  2035: [208, '101001001101', 0],
  2036: [128, '1101001001011', 6],
  2037: [215, '110100100101', 0],
  2038: [204, '110101010010', 0],
  2039: [124, '1101101010100', 5],
  2040: [212, '101101011010', 0],
}

export const LUNAR_FIRST_YEAR = 2024
export const LUNAR_LAST_YEAR = 2040

const DAY_MS = 86_400_000

/** 只按日历上的年月日计算，与时区无关 */
const utc = (year: number, month: number, date: number) => Date.UTC(year, month - 1, date)

const parseDay = (day: string): { year: number; month: number; date: number } | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  return match
    ? { year: Number(match[1]), month: Number(match[2]), date: Number(match[3]) }
    : undefined
}

export type LunarDate = {
  /** 农历年（以春节为界），如 2026 即丙午年 */
  year: number
  /** 1–12；闰月与它前面的那个月同号 */
  month: number
  day: number
  leap: boolean
  /** 这个月有几天（29 或 30）：判断除夕要用 */
  monthDays: number
  /** 这一年的最后一个月 */
  lastMonth: boolean
}

const startOf = (lunarYear: number): number | undefined => {
  const info = YEARS[lunarYear]
  return info ? utc(lunarYear, Math.floor(info[0] / 100), info[0] % 100) : undefined
}

/** 公历日期（YYYY-MM-DD）对应的农历；超出年表范围时为 undefined */
export const lunarOf = (day: string): LunarDate | undefined => {
  const parsed = parseDay(day)
  if (!parsed || parsed.year < LUNAR_FIRST_YEAR || parsed.year > LUNAR_LAST_YEAR) {
    return undefined
  }
  const time = utc(parsed.year, parsed.month, parsed.date)
  // 春节之前的日子还属于上一个农历年
  const thisStart = startOf(parsed.year)
  const year = thisStart !== undefined && time >= thisStart ? parsed.year : parsed.year - 1
  const info = YEARS[year]
  const start = startOf(year)
  if (!info || start === undefined) {
    return undefined
  }
  const [, sizes, leapMonth] = info
  let offset = Math.round((time - start) / DAY_MS)
  let month = 0
  for (let index = 0; index < sizes.length; index++) {
    // 闰月紧跟在同号的月份后面：它不让月份往前走
    const leap = leapMonth > 0 && index === leapMonth
    month += leap ? 0 : 1
    const monthDays = sizes[index] === '1' ? 30 : 29
    if (offset < monthDays) {
      return {
        year,
        month,
        day: offset + 1,
        leap,
        monthDays,
        lastMonth: index === sizes.length - 1,
      }
    }
    offset -= monthDays
  }
  return undefined
}

const MONTH_NAMES = [
  '正月',
  '二月',
  '三月',
  '四月',
  '五月',
  '六月',
  '七月',
  '八月',
  '九月',
  '十月',
  '冬月',
  '腊月',
]
const DAY_TENS = ['初', '十', '廿', '三']
const DIGITS = ['十', '一', '二', '三', '四', '五', '六', '七', '八', '九']

/** 农历的日：初一、初十、十五、二十、廿七、三十 */
export const lunarDayName = (day: number): string =>
  day === 10
    ? '初十'
    : day === 20
      ? '二十'
      : day === 30
        ? '三十'
        : `${DAY_TENS[Math.floor(day / 10)]}${DIGITS[day % 10]}`

/** 「十月廿七」「闰六月初一」 */
export const lunarLabel = (lunar: LunarDate): string =>
  `${lunar.leap ? '闰' : ''}${MONTH_NAMES[lunar.month - 1]}${lunarDayName(lunar.day)}`

const STEMS = '甲乙丙丁戊己庚辛壬癸'
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥'
const ZODIAC = '鼠牛虎兔龙蛇马羊猴鸡狗猪'

/** 农历年的干支与生肖：2026 → 「丙午马年」 */
export const lunarYearName = (lunarYear: number): string => {
  const stem = (((lunarYear - 4) % 10) + 10) % 10
  const branch = (((lunarYear - 4) % 12) + 12) % 12
  return `${STEMS[stem]}${BRANCHES[branch]}${ZODIAC[branch]}年`
}

// ---------- 节气 ----------

/** 二十四节气，从小寒起按公历先后排列：每个月两个 */
export const SOLAR_TERMS: readonly (readonly [string, string])[] = [
  ['小寒', 'Minor Cold'],
  ['大寒', 'Major Cold'],
  ['立春', 'Start of Spring'],
  ['雨水', 'Rain Water'],
  ['惊蛰', 'Awakening of Insects'],
  ['春分', 'Spring Equinox'],
  ['清明', 'Qingming'],
  ['谷雨', 'Grain Rain'],
  ['立夏', 'Start of Summer'],
  ['小满', 'Grain Buds'],
  ['芒种', 'Grain in Ear'],
  ['夏至', 'Summer Solstice'],
  ['小暑', 'Minor Heat'],
  ['大暑', 'Major Heat'],
  ['立秋', 'Start of Autumn'],
  ['处暑', 'End of Heat'],
  ['白露', 'White Dew'],
  ['秋分', 'Autumn Equinox'],
  ['寒露', 'Cold Dew'],
  ['霜降', "Frost's Descent"],
  ['立冬', 'Start of Winter'],
  ['小雪', 'Minor Snow'],
  ['大雪', 'Major Snow'],
  ['冬至', 'Winter Solstice'],
]

/** 每个节气最早落在当月几号 */
const TERM_BASE = [
  5, 20, 3, 18, 5, 20, 4, 19, 5, 20, 5, 21, 6, 22, 7, 22, 7, 22, 8, 23, 7, 22, 6, 21,
]

/**
 * 2024–2040 年每个节气比最早的日子晚几天（北京时间）。由太阳黄经算出，并与通行的节气速算公式逐个对过。
 * 节气的日期四年一轮地慢慢往前挪，所以每一行都只有 0 和 1。
 */
const TERM_OFFSETS: Record<number, string> = {
  2024: '101100000000000000000000',
  2025: '000000010100100101000010',
  2026: '001000110100110101000011',
  2027: '001111111110111111000011',
  2028: '101100000000000000000000',
  2029: '000000010100100101000010',
  2030: '001000110100110101000011',
  2031: '001111111110111111000011',
  2032: '101100000000000000000000',
  2033: '000000010100100101000010',
  2034: '001000110100110101000011',
  2035: '001111110110110111000011',
  2036: '101100000000000000000000',
  2037: '000000010100100101000010',
  2038: '001000110100110101000011',
  2039: '001111110110110111000011',
  2040: '101100000000000000000000',
}

/** 这一天是哪个节气（在 SOLAR_TERMS 里的序号）；不是节气、或超出范围时为 undefined */
export const solarTermIndex = (day: string): number | undefined => {
  const parsed = parseDay(day)
  const offsets = parsed ? TERM_OFFSETS[parsed.year] : undefined
  if (!parsed || !offsets) {
    return undefined
  }
  for (const index of [(parsed.month - 1) * 2, (parsed.month - 1) * 2 + 1]) {
    if (TERM_BASE[index] + Number(offsets[index]) === parsed.date) {
      return index
    }
  }
  return undefined
}

export const solarTermOf = (day: string, zh = true): string | undefined => {
  const index = solarTermIndex(day)
  return index === undefined ? undefined : SOLAR_TERMS[index][zh ? 0 : 1]
}

// ---------- 节日 ----------

type Festival = readonly [month: number, date: number, zh: string, en: string]

/** 农历的传统节日 */
const LUNAR_FESTIVALS: readonly Festival[] = [
  [1, 1, '春节', 'Spring Festival'],
  [1, 15, '元宵节', 'Lantern Festival'],
  [2, 2, '龙抬头', 'Dragon Head-Raising Day'],
  [5, 5, '端午节', 'Dragon Boat Festival'],
  [7, 7, '七夕', 'Qixi'],
  [7, 15, '中元节', 'Ghost Festival'],
  [8, 15, '中秋节', 'Mid-Autumn Festival'],
  [9, 9, '重阳节', 'Double Ninth Festival'],
  [12, 8, '腊八节', 'Laba Festival'],
]

/** 日期固定的公历节日 */
const FIXED_FESTIVALS: readonly Festival[] = [
  [1, 1, '元旦', "New Year's Day"],
  [2, 14, '情人节', "Valentine's Day"],
  [3, 8, '妇女节', "International Women's Day"],
  [5, 1, '劳动节', 'Labour Day'],
  [5, 4, '青年节', 'Youth Day'],
  [6, 1, '儿童节', "Children's Day"],
  [9, 10, '教师节', "Teachers' Day"],
  [10, 1, '国庆节', 'National Day'],
  [12, 24, '平安夜', 'Christmas Eve'],
  [12, 25, '圣诞节', 'Christmas Day'],
  [12, 31, '跨年夜', "New Year's Eve"],
]

/**
 * 这一天的节日（可能不止一个）：农历的传统节日（闰月不过节）、除夕（腊月的最后一天）、
 * 清明与冬至这两个当作节日过的节气，以及日期固定的公历节日。
 */
export const festivalsOf = (day: string, zh = true): string[] => {
  const parsed = parseDay(day)
  if (!parsed) {
    return []
  }
  const names: string[] = []
  const pick = (item: Festival) => item[zh ? 2 : 3]
  const lunar = lunarOf(day)
  if (lunar && !lunar.leap) {
    if (lunar.lastMonth && lunar.day === lunar.monthDays) {
      names.push(zh ? '除夕' : "Chinese New Year's Eve")
    }
    names.push(
      ...LUNAR_FESTIVALS.filter(([month, date]) => month === lunar.month && date === lunar.day).map(
        pick
      )
    )
  }
  const term = solarTermIndex(day)
  if (term === 6) {
    names.push(zh ? '清明节' : 'Qingming Festival')
  }
  if (term === 23) {
    names.push(zh ? '冬至' : 'Winter Solstice')
  }
  names.push(
    ...FIXED_FESTIVALS.filter(
      ([month, date]) => month === parsed.month && date === parsed.date
    ).map(pick)
  )
  return names
}
