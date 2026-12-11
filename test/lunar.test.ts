import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addDays } from '../src/services/daily/days.ts'
import {
  festivalsOf,
  lunarDayName,
  lunarLabel,
  lunarOf,
  lunarYearName,
  solarTermOf,
} from '../src/services/diary/lunar.ts'

test('Spring Festival falls on the published date in every year of the table', () => {
  const days = [
    '2024-02-10',
    '2025-01-29',
    '2026-02-17',
    // 2027、2030 年的朔在午夜前后几分钟：运行环境自带的农历在这两年会差一天，年表不会
    '2027-02-06',
    '2028-01-26',
    '2029-02-13',
    '2030-02-03',
    '2031-01-23',
    '2032-02-11',
    '2033-01-31',
    '2034-02-19',
    '2035-02-08',
    '2036-01-28',
    '2037-02-15',
    '2038-02-04',
    '2039-01-24',
    '2040-02-12',
  ]
  for (const day of days) {
    const lunar = lunarOf(day)
    assert.deepEqual([lunar?.month, lunar?.day, lunar?.leap], [1, 1, false], day)
    assert.equal(lunar?.year, Number(day.slice(0, 4)))
    assert.ok(festivalsOf(day).includes('春节'), day)
    // 前一天是除夕（腊月廿九或三十），属于上一个农历年
    const eve = addDays(day, -1)
    // 2037 年的除夕恰好是 2 月 14 日，后面还跟着一个情人节
    assert.equal(festivalsOf(eve)[0], '除夕', eve)
    assert.equal(lunarOf(eve)?.year, Number(day.slice(0, 4)) - 1)
    assert.equal(lunarOf(eve)?.month, 12)
  }
})

test('lunar dates, labels and year names', () => {
  const today = lunarOf('2026-12-05')
  assert.ok(today)
  assert.equal(lunarLabel(today), '十月廿七')
  assert.equal(lunarYearName(today.year), '丙午马年')
  assert.equal(lunarYearName(2025), '乙巳蛇年')
  assert.equal(lunarYearName(2024), '甲辰龙年')
  // 春节之前还是上一个农历年
  assert.equal(lunarOf('2026-02-16')?.year, 2025)
  assert.equal(lunarLabel(lunarOf('2026-02-16')!), '腊月廿九')
  assert.equal(lunarLabel(lunarOf('2024-01-01')!), '冬月二十')
  assert.equal(lunarDayName(1), '初一')
  assert.equal(lunarDayName(10), '初十')
  assert.equal(lunarDayName(15), '十五')
  assert.equal(lunarDayName(20), '二十')
  assert.equal(lunarDayName(21), '廿一')
  assert.equal(lunarDayName(30), '三十')
  // 超出年表范围、不合法的日期
  assert.equal(lunarOf('2023-12-31'), undefined)
  assert.equal(lunarOf('2041-01-01'), undefined)
  assert.equal(lunarOf('nonsense'), undefined)
})

test('a leap month keeps the number of the month before it and has no festivals', () => {
  // 2025 年闰六月：7 月 25 日是闰六月初一，8 月 23 日才是七月初一
  assert.deepEqual([lunarOf('2025-07-24')?.month, lunarOf('2025-07-24')?.leap], [6, false])
  const leapStart = lunarOf('2025-07-25')
  assert.deepEqual([leapStart?.month, leapStart?.day, leapStart?.leap], [6, 1, true])
  assert.equal(lunarLabel(leapStart!), '闰六月初一')
  assert.equal(lunarLabel(lunarOf('2025-08-22')!), '闰六月廿九')
  assert.equal(lunarLabel(lunarOf('2025-08-23')!), '七月初一')
  // 闰月之后的节日照常：七夕、中秋
  assert.deepEqual(festivalsOf('2025-08-29'), ['七夕'])
  assert.deepEqual(festivalsOf('2025-10-06'), ['中秋节'])
  // 2033 年闰十一月
  assert.equal(lunarLabel(lunarOf('2033-12-22')!), '闰冬月初一')
  assert.equal(lunarLabel(lunarOf('2034-01-20')!), '腊月初一')
  // 2028 年闰五月：端午只在正常的五月过，闰五月初五不是节日
  assert.deepEqual(festivalsOf('2028-05-28'), ['端午节'])
  const leapFifth = lunarOf('2028-06-27')
  assert.deepEqual([leapFifth?.month, leapFifth?.day, leapFifth?.leap], [5, 5, true])
  assert.deepEqual(festivalsOf('2028-06-27'), [])
})

test('traditional festivals fall on the right days', () => {
  assert.deepEqual(festivalsOf('2024-09-17'), ['中秋节'])
  assert.deepEqual(festivalsOf('2026-09-25'), ['中秋节'])
  assert.deepEqual(festivalsOf('2027-09-15'), ['中秋节'])
  assert.deepEqual(festivalsOf('2030-09-12'), ['中秋节'])
  assert.deepEqual(festivalsOf('2025-05-31'), ['端午节'])
  assert.deepEqual(festivalsOf('2026-06-19'), ['端午节'])
  assert.deepEqual(festivalsOf('2026-03-03'), ['元宵节'])
  assert.deepEqual(festivalsOf('2026-10-18'), ['重阳节'])
  assert.deepEqual(festivalsOf('2026-02-16'), ['除夕'])
  // 国庆与中秋撞在一起的年份两个都有
  assert.deepEqual(festivalsOf('2025-10-01'), ['国庆节'])
  assert.deepEqual(festivalsOf('2026-01-01'), ['元旦'])
  assert.deepEqual(festivalsOf('2026-12-25'), ['圣诞节'])
  assert.deepEqual(festivalsOf('2026-12-25', false), ['Christmas Day'])
  assert.deepEqual(festivalsOf('2026-12-05'), [])
})

test('solar terms: 清明, 冬至 and the rest', () => {
  assert.equal(solarTermOf('2024-04-04'), '清明')
  assert.equal(solarTermOf('2025-04-04'), '清明')
  assert.equal(solarTermOf('2026-04-05'), '清明')
  assert.equal(solarTermOf('2027-04-05'), '清明')
  assert.equal(solarTermOf('2026-04-04'), undefined)
  assert.deepEqual(festivalsOf('2026-04-05'), ['清明节'])
  assert.equal(solarTermOf('2024-12-21'), '冬至')
  assert.equal(solarTermOf('2025-12-21'), '冬至')
  assert.equal(solarTermOf('2026-12-22'), '冬至')
  assert.equal(solarTermOf('2027-12-22'), '冬至')
  assert.deepEqual(festivalsOf('2026-12-22'), ['冬至'])
  assert.equal(solarTermOf('2026-12-07'), '大雪')
  assert.equal(solarTermOf('2026-02-04'), '立春')
  assert.equal(solarTermOf('2025-02-03'), '立春')
  // 2026 年的雨水在 2 月 18 日深夜（通行的速算公式在这里要减一天）
  assert.equal(solarTermOf('2026-02-18'), '雨水')
  assert.equal(solarTermOf('2026-03-20'), '春分')
  assert.equal(solarTermOf('2026-06-21'), '夏至')
  assert.equal(solarTermOf('2026-09-23'), '秋分')
  assert.equal(solarTermOf('2026-12-22', false), 'Winter Solstice')
  assert.equal(solarTermOf('2041-12-21'), undefined)
  // 每年二十四个，每个月两个
  for (let year = 2024; year <= 2040; year++) {
    let count = 0
    for (let day = `${year}-01-01`; day.startsWith(String(year)); day = addDays(day, 1)) {
      count += solarTermOf(day) ? 1 : 0
    }
    assert.equal(count, 24, String(year))
  }
})

test('the table agrees with the runtime calendar wherever that one is right', (t) => {
  const format = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  })
  const parts = (day: string) =>
    Object.fromEntries(
      format.formatToParts(new Date(`${day}T00:00:00Z`)).map((part) => [part.type, part.value])
    )
  if (parts('2025-01-29').month !== '正月') {
    t.skip('this runtime has no Chinese calendar data')
    return
  }
  // 运行环境在这两段日子里差一天（朔在午夜前后）：见 lunar.ts 开头的说明
  const skip = (day: string) =>
    (day >= '2027-02-06' && day <= '2027-03-07') || (day >= '2030-02-02' && day <= '2030-03-03')
  let compared = 0
  for (let day = '2024-01-01'; day <= '2040-12-31'; day = addDays(day, 1)) {
    if (skip(day)) {
      continue
    }
    const lunar = lunarOf(day)
    assert.ok(lunar, day)
    const expected = parts(day)
    const month = `${lunar.leap ? '闰' : ''}${
      [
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
        '十一月',
        '腊月',
      ][lunar.month - 1]
    }`
    assert.equal(`${month}${lunar.day}`, `${expected.month}${expected.day}`, day)
    compared += 1
  }
  assert.ok(compared > 6000)
})
