import { CHARACTER_FILE_FORMAT, fromCharacterFile, toCharacterFile } from './core.js'
import {
  decodeBase64,
  encodeBase64,
  getPngText,
  readPngChunks,
  setPngText,
  writePngChunks,
} from './png.js'
import { LIMITS, normalizeCharacter, type Character, type FieldOrigin } from './types.js'

/**
 * 通行的角色卡格式（Character Card V2 / V3，SillyTavern 等工具使用）与本应用角色档案之间的转换。只做纯计算。
 * - 导入：JSON 文件，或把 JSON 以 base64 藏在 tEXt 数据块里的 PNG（V2 的关键字是 chara，V3 是 ccv3）。
 * - 导出：把 V2 的卡写进一张 PNG。
 * 卡里自带的指令（system_prompt、post_history_instructions）不会执行：对话的规则由本应用的提示词负责，
 * 导入的卡不能改写它。这些指令只在导入时给用户看一眼。
 */

export type ImportedCard = {
  character: Character
  /** 卡里自带的指令：只展示，不生效 */
  instructions: string
  format: 'jingxi' | 'v1' | 'v2' | 'v3'
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/

/**
 * 替换卡里的宏：{{char}} 换成角色名；{{user}} 在对白里换成「你」，在描述里换成「用户」（英文内容用 you / the user）。
 * 旧写法 <BOT>、<USER> 一并处理；{{original}} 与注释宏去掉；其余不认识的宏保持原样。
 */
export const replaceMacros = (text: string, name: string, dialogue = false): string => {
  const zh = CJK.test(text)
  const user = dialogue ? (zh ? '你' : 'you') : zh ? '用户' : 'the user'
  return text
    .replace(/\{\{\s*char\s*\}\}|<BOT>/gi, name)
    .replace(/\{\{\s*user\s*\}\}|<USER>/gi, user)
    .replace(/\{\{\s*original\s*\}\}/gi, '')
    .replace(/\{\{\/\/[\s\S]*?\}\}/g, '')
}

/**
 * 解析示例对话（mes_example）：以 <START> 分段，每段里 {{user}}: 与 {{char}}:（或角色名:）开头的行各是一句，
 * 同一个人连着说的几行并成一句。一句用户的话配上紧跟着的一句角色的话，成为一条示例。
 */
export const parseExamples = (
  text: string,
  name: string
): { user: string; character: string }[] => {
  const examples: { user: string; character: string }[] = []
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const speaker = new RegExp(
    `^\\s*(\\{\\{\\s*user\\s*\\}\\}|<USER>|\\{\\{\\s*char\\s*\\}\\}|<BOT>${escaped ? `|${escaped}` : ''})\\s*[:：]\\s*`,
    'i'
  )
  for (const block of text.split(/<START>/i)) {
    const turns: { user: boolean; text: string }[] = []
    for (const row of block.replace(/\r\n?/g, '\n').split('\n')) {
      const match = speaker.exec(row)
      if (match) {
        turns.push({ user: /user/i.test(match[1]), text: row.slice(match[0].length) })
      } else if (turns.length > 0 && row.trim()) {
        turns[turns.length - 1].text += `\n${row}`
      }
    }
    for (let index = 0; index + 1 < turns.length; index++) {
      const [ask, reply] = [turns[index], turns[index + 1]]
      if (ask.user && !reply.user && ask.text.trim() && reply.text.trim()) {
        examples.push({
          user: replaceMacros(ask.text.trim(), name, true),
          character: replaceMacros(reply.text.trim(), name, true),
        })
        index += 1
      }
    }
  }
  return examples.slice(0, LIMITS.examples)
}

/**
 * 描述里明显是「名目: 内容」的行（年龄、身份、外貌…）拆成基本信息，其余留作经历。
 * 至少有两行这样的才算：只有一行多半只是句子里恰好有个冒号。「性格」那一行归到性格。
 */
export const splitDescription = (
  description: string,
  name: string
): { basics: { label: string; value: string }[]; personality: string; rest: string } => {
  const rows = description.replace(/\r\n?/g, '\n').split('\n')
  const pair = /^\s*[-*•]?\s*([^:：\n]{1,20})[:：]\s*(\S.{0,199})$/
  const found = rows.map((row) => {
    const match = pair.exec(row)
    // 名目里有句读的是一句话，不是名目
    return match && !/[，。,.!?！？]/.test(match[1])
      ? { label: match[1].trim(), value: match[2].trim() }
      : null
  })
  if (found.filter(Boolean).length < 2) {
    return { basics: [], personality: '', rest: description.trim() }
  }
  const basics: { label: string; value: string }[] = []
  const rest: string[] = []
  let personality = ''
  rows.forEach((row, index) => {
    const item = found[index]
    if (!item) {
      rest.push(row)
    } else if (/^(personality|性格)$/i.test(item.label)) {
      personality = item.value
    } else if (/^(name|名字|姓名)$/i.test(item.label) && item.value === name) {
      // 名字已经在卡上，不重复
    } else if (basics.length < LIMITS.basics) {
      basics.push(item)
    } else {
      rest.push(row)
    }
  })
  return {
    basics,
    personality,
    rest: rest
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  }
}

/** 设定集（character_book）里启用的条目按顺序连成一段，作为世界观；放不下的条目舍去 */
const worldOf = (book: unknown, name: string): string => {
  const entries = isRecord(book) && Array.isArray(book.entries) ? book.entries : []
  const parts = entries
    .filter(isRecord)
    .filter((entry) => entry.enabled !== false && str(entry.content).trim())
    .sort((a, b) => (Number(a.insertion_order) || 0) - (Number(b.insertion_order) || 0))
    .map((entry) => {
      const title = str(entry.name) || strings(entry.keys)[0] || ''
      const content = replaceMacros(str(entry.content).trim(), name)
      return title && !content.includes(title) ? `【${title}】${content}` : content
    })
  let world = ''
  for (const part of parts) {
    const next = world ? `${world}\n${part}` : part
    if (next.length > LIMITS.world) {
      // 第一条就放不下时截断，否则到此为止
      world ||= part.slice(0, LIMITS.world)
      break
    }
    world = next
  }
  return world
}

/** 把 V1 / V2 / V3 卡的数据映射成角色档案的字段 */
const mapCard = (data: Record<string, unknown>, id: string, now: number): ImportedCard | null => {
  const name = str(data.name).trim()
  if (!name) {
    return null
  }
  const macro = (value: unknown, dialogue = false) =>
    replaceMacros(str(value), name, dialogue).trim()
  const description = splitDescription(macro(data.description), name)
  const scenario = str(data.scenario)
  // 写到用户的情境说的是「用户是谁、两人什么关系」；没有写到用户的是故事开场的场景
  const aboutUser = /\{\{\s*user\s*\}\}|<USER>/i.test(scenario)
  const extensions = isRecord(data.extensions) ? data.extensions : {}
  const depthPrompt = isRecord(extensions.depth_prompt) ? str(extensions.depth_prompt.prompt) : ''
  const content: Partial<Character> = {
    aliases: [str(data.nickname)].filter((alias) => alias && alias !== name),
    tags: strings(data.tags),
    basics: description.basics,
    personality: [macro(data.personality), description.personality].filter(Boolean).join('\n'),
    background: description.rest,
    scene: aboutUser ? '' : macro(scenario),
    relationship: aboutUser ? macro(scenario) : '',
    greeting: macro(data.first_mes, true),
    altGreetings: strings(data.alternate_greetings).map((item) => macro(item, true)),
    examples: parseExamples(str(data.mes_example), name),
    world: worldOf(data.character_book, name),
    creatorNotes: str(data.creator_notes).trim(),
  }
  const card = normalizeCharacter(
    {
      ...content,
      id,
      name,
      source: { type: 'imported', title: '', medium: '' },
      createdAt: now,
      updatedAt: now,
    },
    now
  )
  if (!card) {
    return null
  }
  // 导入的内容视同「来自资料」（没有链接）：之后用户改动时，「已修改 / 恢复原样」照常可用
  const record = card as unknown as Record<string, unknown>
  const origin: Record<string, FieldOrigin> = {}
  for (const field of Object.keys(content)) {
    const value = record[field]
    if (field !== 'creatorNotes' && (Array.isArray(value) ? value.length > 0 : Boolean(value))) {
      origin[field] = 'source'
    }
  }
  const instructions = [
    macro(data.system_prompt),
    macro(data.post_history_instructions),
    replaceMacros(depthPrompt, name).trim(),
  ]
    .filter(Boolean)
    .join('\n\n')
  return { character: { ...card, origin }, instructions, format: 'v1' }
}

/** 本应用导出的卡在 extensions 里带着完整的档案：再导入时原样取回，不经过有损的字段映射 */
const EXTENSION_KEY = 'jingxi'

/**
 * 读入一个 JSON 角色文件：本应用的角色文件、Character Card V3 / V2，或没有版本标记的 V1（字段直接在顶层）。
 * 得到一张新的角色卡（用传入的 ID，不会覆盖已有角色）。认不出来或内容不合法时返回 null。
 */
export const parseCardJson = (json: string, id: string, now = Date.now()): ImportedCard | null => {
  let file: unknown
  try {
    file = JSON.parse(json)
  } catch {
    return null
  }
  if (!isRecord(file)) {
    return null
  }
  if (file.format === CHARACTER_FILE_FORMAT) {
    const character = fromCharacterFile(json, id, now)
    return character ? { character, instructions: '', format: 'jingxi' } : null
  }
  const versioned = file.spec === 'chara_card_v2' || file.spec === 'chara_card_v3'
  const data = versioned && isRecord(file.data) ? file.data : versioned ? null : file
  if (!data || (!versioned && !('first_mes' in data) && !('description' in data))) {
    return null
  }
  const own = isRecord(data.extensions) ? data.extensions[EXTENSION_KEY] : undefined
  if (isRecord(own) && own.format === CHARACTER_FILE_FORMAT) {
    const character = fromCharacterFile(JSON.stringify(own), id, now)
    if (character) {
      return { character, instructions: '', format: 'jingxi' }
    }
  }
  const card = mapCard(data, id, now)
  return card
    ? { ...card, format: file.spec === 'chara_card_v3' ? 'v3' : versioned ? 'v2' : 'v1' }
    : null
}

/**
 * 读入一张 PNG 角色卡：先找 V3 的 ccv3 数据块，再找 V2 的 chara。图片本身由调用方用作头像。
 * 不是 PNG、文件损坏（CRC 不符）或里面没有角色卡时返回 null。
 */
export const parseCardPng = (
  bytes: Uint8Array,
  id: string,
  now = Date.now()
): ImportedCard | null => {
  let chunks
  try {
    chunks = readPngChunks(bytes)
  } catch {
    return null
  }
  for (const keyword of ['ccv3', 'chara']) {
    const encoded = getPngText(chunks, keyword)
    const json = encoded === null ? null : decodeBase64(encoded)
    const card = json === null ? null : parseCardJson(json, id, now)
    if (card) {
      return card
    }
  }
  return null
}

const section = (title: string, body: string) => (body.trim() ? `${title}\n${body.trim()}` : '')

/**
 * 导出为 Character Card V2 的 JSON 对象。别的工具只认识 description、personality 等几个字段，
 * 所以基本信息、经历、说话方式、原作台词、人际关系、世界观与时间点都写进 description；
 * 完整的档案另放在 extensions 里，本应用再导入时原样取回。头像、声音与修订记录不带出去。
 */
export const toCardV2 = (character: Character, zh = true): Record<string, unknown> => {
  const { speech } = character
  const colon = zh ? '：' : ': '
  const description = [
    character.basics.map((item) => `${item.label}${colon}${item.value}`).join('\n'),
    character.background,
    section(
      zh ? '【说话方式】' : '[How they speak]',
      [
        speech.style,
        speech.selfReference
          ? `${zh ? '自称' : 'Refers to self as'}${colon}${speech.selfReference}`
          : '',
        speech.catchphrases.length
          ? `${zh ? '口头禅' : 'Catchphrases'}${colon}${speech.catchphrases.join(zh ? '、' : ', ')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    ),
    section(
      zh ? '【原作台词】' : '[Lines from the original]',
      character.quotes
        .map(
          (item) =>
            `- ${item.text}${item.context ? (zh ? `（${item.context}）` : ` (${item.context})`) : ''}`
        )
        .join('\n')
    ),
    section(
      zh ? '【人际关系】' : '[Relationships]',
      character.relationships
        .map((item) =>
          [
            `- ${item.name}${item.relation ? (zh ? `（${item.relation}）` : ` (${item.relation})`) : ''}`,
            item.address
              ? `${zh ? '称呼对方' : 'calls them '}${zh ? `「${item.address}」` : `"${item.address}"`}`
              : '',
            item.attitude,
          ]
            .filter(Boolean)
            .join(zh ? '，' : ', ')
        )
        .join('\n')
    ),
    section(zh ? '【世界观】' : '[World]', character.world),
    section(zh ? '【时间点】' : '[Point in time]', character.timeline),
  ]
    .filter((part) => part.trim())
    .join('\n\n')
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: character.name,
      description,
      personality: [character.userNotes, character.personality].filter(Boolean).join('\n\n'),
      scenario: [character.relationship, character.scene].filter(Boolean).join('\n\n'),
      first_mes: character.greeting,
      mes_example: character.examples
        .map((item) => `<START>\n{{user}}: ${item.user}\n{{char}}: ${item.character}`)
        .join('\n'),
      creator_notes: character.creatorNotes ?? character.tagline,
      system_prompt: '',
      post_history_instructions: '',
      alternate_greetings: character.altGreetings,
      tags: character.tags,
      creator: '',
      character_version: '',
      extensions: { [EXTENSION_KEY]: JSON.parse(toCharacterFile(character)) as unknown },
    },
  }
}

/** 把角色写进一张 PNG（头像，或生成的字标图片）：得到别的工具也能导入的 V2 角色卡 */
export const toCardPng = (
  character: Character,
  image: Uint8Array,
  zh = true
): Uint8Array<ArrayBuffer> =>
  writePngChunks(
    setPngText(
      readPngChunks(image),
      'chara',
      encodeBase64(JSON.stringify(toCardV2(character, zh))),
      ['chara', 'ccv3']
    )
  )
