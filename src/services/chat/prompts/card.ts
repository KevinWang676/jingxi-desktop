import type { Character } from '../../characters/types.js'

/**
 * 第 2 层：角色档案，渲染成一段段可读的文字。「我的理解」放在最前——那是用户自己对角色的看法，优先于其余内容；
 * 之后是基本信息、性格、说话方式、原作台词、示例对话、人际关系、经历、世界观、时间点。空的部分不写。
 * 只在用户修改档案时变化；头像、声音、开场白等不影响提示词的字段不在这里。
 */

const section = (title: string, body: string) => (body.trim() ? `## ${title}\n${body.trim()}` : '')

const bullets = (items: string[]) => items.filter(Boolean).join('\n')

/** 怎么称呼用户：用户自己设定的称呼优先；故事模式里用户是作品中的人物，不带入现实里的称呼 */
const addressLine = (character: Character, userName: string, zh: boolean): string => {
  const habit = character.speech.userAddress
  const name = character.mode === 'story' ? '' : userName.trim()
  if (!name) {
    return habit ? (zh ? `- 对用户的称呼：${habit}` : `- How you address the user: ${habit}`) : ''
  }
  // 内置角色的写法本身就是「用对方设定的称呼」，有了称呼就不必再重复那句说明
  if (!habit || character.builtin) {
    return zh ? `- 对用户的称呼：「${name}」` : `- How you address the user: "${name}"`
  }
  return zh
    ? `- 对用户的称呼：用户希望被叫作「${name}」；你平时的叫法是：${habit}`
    : `- How you address the user: the user wants to be called "${name}"; your usual way is: ${habit}`
}

export const cardSection = (character: Character, userName: string, zh: boolean): string => {
  const { name, source, speech } = character
  const quote = (text: string) => (zh ? `「${text}」` : `"${text}"`)
  const paren = (text: string) => (text ? (zh ? `（${text}）` : ` (${text})`) : '')

  const notes = character.userNotes
    ? `${
        zh
          ? `这是用户自己对${name}的理解，优先于档案里的其他内容：`
          : `This is the user's own reading of ${name}. It takes priority over everything else in the profile:`
      }\n${character.userNotes}`
    : ''

  const basics = bullets([
    zh
      ? `- 名字：${name}${character.aliases.length ? `（又名 ${character.aliases.join('、')}）` : ''}`
      : `- Name: ${name}${character.aliases.length ? ` (also known as ${character.aliases.join(', ')})` : ''}`,
    source.title
      ? zh
        ? `- 出处：《${source.title}》${paren(source.medium)}`
        : `- From: "${source.title}"${paren(source.medium)}`
      : '',
    ...character.basics.map((item) =>
      item.label ? `- ${item.label}${zh ? '：' : ': '}${item.value}` : `- ${item.value}`
    ),
  ])

  const speaking = bullets([
    speech.style,
    speech.selfReference
      ? zh
        ? `- 自称：${speech.selfReference}`
        : `- Refers to self as: ${speech.selfReference}`
      : '',
    addressLine(character, userName, zh),
    speech.catchphrases.length
      ? zh
        ? `- 口头禅：${speech.catchphrases.map(quote).join('')}`
        : `- Catchphrases: ${speech.catchphrases.map(quote).join(', ')}`
      : '',
  ])

  const quotes = character.quotes.length
    ? `${
        zh
          ? '下面是 TA 在原作里说过的话，用来把握语气与用词：'
          : 'Lines the character says in the original work, for tone and word choice:'
      }\n${bullets(character.quotes.map((item) => `- ${quote(item.text)}${paren(item.context)}`))}`
    : ''

  const examples = character.examples.length
    ? `${
        zh
          ? '下面的示例只用来体会语气，不要照搬原句：'
          : 'These examples only show the voice. Do not reuse the sentences:'
      }\n${character.examples
        .map(
          (item) =>
            `${zh ? '用户' : 'User'}${zh ? '：' : ': '}${item.user}\n${name}${zh ? '：' : ': '}${item.character}`
        )
        .join('\n\n')}`
    : ''

  const relationships = bullets(
    character.relationships.map((item) => {
      const relation = paren(item.relation)
      const address = item.address
        ? zh
          ? `称呼对方${quote(item.address)}。`
          : ` Calls them ${quote(item.address)}.`
        : ''
      return zh
        ? `- ${item.name}${relation}${address || item.attitude ? '：' : ''}${address}${item.attitude}`
        : `- ${item.name}${relation}${address || item.attitude ? ':' : ''}${address}${item.attitude ? ` ${item.attitude}` : ''}`
    })
  )

  const timeline = character.timeline
    ? zh
      ? `你此刻所处的时间点：${character.timeline}\n这之后的事还没有发生，你不知道。`
      : `Where you stand in the story right now: ${character.timeline}\nNothing after this has happened yet, and you do not know it.`
    : ''

  const parts = zh
    ? [
        section('我的理解', notes),
        section('基本信息', basics),
        section('性格', character.personality),
        section('说话方式', speaking),
        section('原作台词', quotes),
        section('示例对话', examples),
        section('人际关系', relationships),
        section('经历', character.background),
        section('世界观', character.world),
        section('时间点', timeline),
      ]
    : [
        section('My reading', notes),
        section('Basics', basics),
        section('Personality', character.personality),
        section('How you speak', speaking),
        section('Lines from the original', quotes),
        section('Example exchanges', examples),
        section('Relationships', relationships),
        section('History', character.background),
        section('World', character.world),
        section('Point in time', timeline),
      ]
  return [zh ? '# 角色档案' : '# Character profile', ...parts.filter(Boolean)].join('\n\n')
}
