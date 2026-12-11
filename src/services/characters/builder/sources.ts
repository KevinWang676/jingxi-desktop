import type { Candidate } from './candidates.js'
import { foldedIncludes } from './fold.js'

/**
 * 查资料这一步的纯计算：搜什么、哪些结果值得通读、读回来的资料怎么塞进有限的篇幅。
 * 搜索与阅读每天有次数上限，一次生成最多 5 次搜索、6 次阅读。
 */

/** 一次生成（含确认是哪一位的那一次）最多搜索几次 */
export const MAX_SEARCHES = 5
/** 一次生成最多通读几个网页 */
export const MAX_READS = 6
/** 交给模型的资料总字数上限 */
export const MATERIAL_BUDGET = 60_000
/** 没有通读、只用搜索摘录的结果最多带几条 */
const MAX_EXCERPTS = 10
/** 短于这个长度的摘录没有信息量 */
const MIN_EXCERPT_CHARS = 80

export type SearchHit = {
  title: string
  url: string
  snippet: string
  siteName: string | null
  /** 搜索服务从页面正文里摘出的相关段落；没有时为 null */
  content: string | null
}

export type Site = {
  /** 界面上显示的站点名 */
  label: string
  /** 排序时的加分：角色资料最可靠的几个百科排在前面 */
  weight: number
}

/** 优先采用的资料站：萌娘百科、百度百科、维基百科、Fandom、Bangumi，其次是各游戏的中文 Wiki */
const PREFERRED: { match: RegExp; label: string; weight: number }[] = [
  { match: /(^|\.)moegirl\.(org\.cn|org|uk|tw)$/, label: '萌娘百科', weight: 50 },
  { match: /(^|\.)baike\.baidu\.com$/, label: '百度百科', weight: 45 },
  { match: /(^|\.)wikipedia\.org$/, label: '维基百科', weight: 45 },
  { match: /(^|\.)fandom\.com$/, label: 'Fandom', weight: 45 },
  { match: /(^|\.)(bgm\.tv|bangumi\.tv|chii\.in)$/, label: 'Bangumi', weight: 35 },
  { match: /(^|\.)wiki\.biligame\.com$/, label: 'BWIKI', weight: 30 },
  { match: /(^|\.)huijiwiki\.com$/, label: '灰机wiki', weight: 30 },
  { match: /(^|\.)wiki\.hoyolab\.com$/, label: 'HoYoWiki', weight: 25 },
  { match: /(^|\.)wikiquote\.org$/, label: '维基语录', weight: 40 },
]

/** 视频、社交与购物网站：正文读不出角色资料，不值得花一次阅读 */
const LOW_VALUE =
  /(^|\.)(bilibili\.com|youtube\.com|youtu\.be|douyin\.com|tiktok\.com|weibo\.com|weibo\.cn|x\.com|twitter\.com|taobao\.com|tmall\.com|jd\.com|xiaohongshu\.com|instagram\.com|facebook\.com|music\.163\.com|iqiyi\.com|youku\.com|v\.qq\.com)$/

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** 网址所属的站点：认识的资料站给出中文名，其余用域名 */
export const siteOf = (url: string): Site => {
  const host = hostOf(url)
  const known = PREFERRED.find((site) => site.match.test(host))
  if (known) {
    return { label: known.label, weight: known.weight }
  }
  // B 站的 Wiki 在上面已经认出来了，这里剩下的是视频页
  return { label: host.replace(/^(www|m|zh|mzh)\./, ''), weight: LOW_VALUE.test(host) ? -100 : 0 }
}

/** 判断两个网址是不是同一页：忽略协议、移动版域名、末尾的斜杠与页内锚点 */
export const pageKey = (url: string): string => {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname
      .toLowerCase()
      .replace(/^(www|m)\./, '')
      // 萌娘百科有好几个镜像域名（moegirl.org.cn、moegirl.uk、moegirl.tw…），内容是同一份
      .replace(/^([a-z]+\.)?moegirl\.[a-z.]+$/, 'moegirl')
      .replace(/^zh\.m\.wikipedia/, 'zh.wikipedia')
    // MediaWiki 的另一种地址写法：index.php?title=条目名&variant=…
    const title = /\/index\.php$/.test(parsed.pathname) ? parsed.searchParams.get('title') : null
    if (title) {
      return `${host}/${title.replace(/ /g, '_')}`
    }
    let path = parsed.pathname
    try {
      path = decodeURIComponent(path)
    } catch {
      // 不合法的转义保持原样
    }
    // 中文维基的各种字形变体是同一页
    path = path.replace(/^\/(zh|zh-[a-z]+)\//, '/wiki/').replace(/\/+$/, '')
    return `${host}${path}${parsed.search}`
  } catch {
    return url
  }
}

export type RankedHit = SearchHit & {
  site: string
  score: number
}

/**
 * 把几次搜索的结果合在一起排序：同一页只留一条（摘录取最长的）。
 * 排在前面的是：优先的资料站、标题里有角色名、提到了作品名、被几次搜索同时找到、在各自结果里靠前。
 * 标题和摘要里都没有角色名的结果排除——同名的别的条目（如《原神》的派蒙与恶魔学里的派蒙）靠作品名区分。
 */
export const rankHits = (
  batches: SearchHit[][],
  candidate: Pick<Candidate, 'name' | 'work' | 'originalName'>
): RankedHit[] => {
  const names = [candidate.name, candidate.originalName].filter(Boolean)
  const merged = new Map<
    string,
    { hit: SearchHit; found: number; best: number; content: string | null }
  >()
  for (const batch of batches) {
    batch.forEach((hit, position) => {
      if (!/^https?:\/\//i.test(hit.url)) {
        return
      }
      const key = pageKey(hit.url)
      const known = merged.get(key)
      if (known) {
        known.found += 1
        known.best = Math.min(known.best, position)
        if ((hit.content?.length ?? 0) > (known.content?.length ?? 0)) {
          known.content = hit.content
        }
      } else {
        merged.set(key, { hit, found: 1, best: position, content: hit.content })
      }
    })
  }
  const ranked: RankedHit[] = []
  for (const { hit, found, best, content } of merged.values()) {
    const site = siteOf(hit.url)
    const body = `${hit.snippet} ${content ?? ''}`
    const inTitle = names.some((name) => foldedIncludes(hit.title, name))
    const inBody = names.some((name) => foldedIncludes(body, name))
    if (!inTitle && !inBody) {
      continue
    }
    const aboutWork = foldedIncludes(`${hit.title} ${body}`, candidate.work)
    const score =
      site.weight +
      (inTitle ? 30 : 0) +
      (candidate.work ? (aboutWork ? 15 : -25) : 0) +
      (found - 1) * 5 -
      best
    ranked.push({ ...hit, content, site: site.label, score })
  }
  return ranked.sort((a, b) => b.score - a.score)
}

/**
 * 选出值得通读的网页：按排序取前几个，同一个站最多两页（同一个站的两页多半重复），
 * 视频、社交网站与明显无关的结果不读。
 */
export const pickPages = (ranked: RankedHit[], max = MAX_READS, perSite = 2): RankedHit[] => {
  const picked: RankedHit[] = []
  const used = new Map<string, number>()
  for (const hit of ranked) {
    const count = used.get(hit.site) ?? 0
    if (hit.score < 0 || count >= perSite || /\.(pdf|docx?|pptx?|xlsx?)($|\?)/i.test(hit.url)) {
      continue
    }
    picked.push(hit)
    used.set(hit.site, count + 1)
    if (picked.length >= max) {
      break
    }
  }
  return picked
}

export type Query = {
  /** 这次搜索查的是哪一方面，界面据此显示进度 */
  topic: 'profile' | 'quotes' | 'relations' | 'timeline' | 'original'
  query: string
}

/**
 * 查资料要搜的几个方面：设定与性格、台词与语录、人际关系与经历、剧情时间线，模型给出了原文名时再搜一次原文名。
 * budget 是还能用的搜索次数：不够五次时，人际关系与剧情并成一次，再不够就按重要程度取前几个。
 * 查询里带上资料站的名字，搜索引擎更容易把百科条目排在前面。
 */
export const planQueries = (
  candidate: Pick<Candidate, 'name' | 'work' | 'originalName'>,
  budget: number,
  zh: boolean
): Query[] => {
  const subject = [candidate.work, candidate.name].filter(Boolean).join(' ')
  const original =
    candidate.originalName && candidate.originalName !== candidate.name
      ? candidate.originalName
      : ''
  const queries: Query[] = zh
    ? [
        { topic: 'profile', query: `${subject} 角色设定 性格 萌娘百科` },
        { topic: 'quotes', query: `${subject} 经典台词 语录` },
        { topic: 'relations', query: `${subject} 人物关系 经历 百度百科` },
        { topic: 'timeline', query: `${subject} 剧情 时间线` },
      ]
    : [
        { topic: 'profile', query: `${subject} character personality wiki` },
        { topic: 'quotes', query: `${subject} quotes lines` },
        { topic: 'relations', query: `${subject} relationships backstory` },
        { topic: 'timeline', query: `${subject} story timeline` },
      ]
  if (original) {
    queries.push({ topic: 'original', query: `${original} ${candidate.work}`.trim() })
  }
  const limit = Math.max(0, Math.min(budget, MAX_SEARCHES))
  if (queries.length > limit && limit >= 3) {
    const merged: Query = zh
      ? { topic: 'relations', query: `${subject} 人物关系 经历 剧情` }
      : { topic: 'relations', query: `${subject} relationships backstory story` }
    return [queries[0], queries[1], merged, ...queries.slice(4)].slice(0, limit)
  }
  return queries.slice(0, limit)
}

export type Material = {
  url: string
  title: string
  site: string
  text: string
  /** 通读的正文为 true；只有搜索摘录的为 false */
  full: boolean
}

/** 搜索结果里没有通读的那些，用搜索服务摘出的段落（没有就用摘要）作为补充资料 */
export const excerptsOf = (ranked: RankedHit[], readUrls: ReadonlySet<string>): Material[] => {
  const read = new Set([...readUrls].map(pageKey))
  const excerpts: Material[] = []
  for (const hit of ranked) {
    const text = (hit.content?.trim() || hit.snippet.trim()).replace(/\n{3,}/g, '\n\n')
    if (hit.score < 0 || read.has(pageKey(hit.url)) || text.length < MIN_EXCERPT_CHARS) {
      continue
    }
    excerpts.push({ url: hit.url, title: hit.title, site: hit.site, text, full: false })
    if (excerpts.length >= MAX_EXCERPTS) {
      break
    }
  }
  return excerpts
}

/**
 * 整理读回来的网页正文：去掉百科里的脚注角标（[12]、[注 3]）与「[编辑]」。
 * 这些记号夹在句子中间，模型摘录台词时会把它们一起抄进去。
 */
export const cleanPageText = (text: string): string =>
  text
    .replace(/\[(?:\d{1,3}|注\s?\d{1,3}|来源请求|編輯|编辑)\]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

/** 截到 max 个字以内，尽量停在段落或句子的结尾 */
const clip = (text: string, max: number): string => {
  if (text.length <= max) {
    return text
  }
  const cut = text.slice(0, max)
  const stop = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('。'), cut.lastIndexOf('. '))
  return stop > max * 0.8 ? cut.slice(0, stop + 1) : cut
}

/**
 * 把资料压进总字数上限：短的全文保留，省下的篇幅让给长的（长的平分剩余的篇幅）。
 * 顺序不变；分不到篇幅的（条数太多）丢掉。
 */
export const budgetMaterial = (all: Material[], total = MATERIAL_BUDGET): Material[] => {
  const items = all.filter((item) => item.text.trim() !== '')
  const allowance = Array.from({ length: items.length }, () => 0)
  let pending = items.map((_, index) => index)
  let remaining = total
  while (pending.length > 0) {
    const share = Math.floor(remaining / pending.length)
    const fits = pending.filter((index) => items[index].text.length <= share)
    if (fits.length === 0) {
      for (const index of pending) {
        allowance[index] = share
      }
      break
    }
    for (const index of fits) {
      allowance[index] = items[index].text.length
      remaining -= allowance[index]
    }
    pending = pending.filter((index) => !fits.includes(index))
  }
  return items.flatMap((item, index) =>
    allowance[index] >= Math.min(MIN_EXCERPT_CHARS, item.text.length)
      ? [{ ...item, text: clip(item.text, allowance[index]) }]
      : []
  )
}

/** 交给模型的资料正文：每份带编号、标题与站点，模型据此注明各部分用了哪几份 */
export const formatMaterial = (items: Material[]): string =>
  items
    .map((item, index) => `=== [${index + 1}] ${item.title} — ${item.site} ===\n${item.text}`)
    .join('\n\n')
