import { formatDay, isProtected, MEMORY_KINDS, SHARED, type Lang, type MemoryItem } from './core.js'
import { KIND_LABELS } from './prompt.js'

/**
 * 把全部记忆导出成一份人能直接读的 Markdown：按范围、再按类别列出，每条带着记下的日期、出处、
 * 待确认与敏感的标记，以及更早的说法。记忆是用户自己的东西，应该能原样带走。
 */

export type ExportOptions = {
  lang: Lang
  now: number
  /** 角色 ID → 名字；角色已经不在时返回 undefined */
  characterName: (id: string) => string | undefined
  /** 对话 ID → 标题；对话已经不在时返回 undefined */
  sessionTitle?: (id: string) => string | undefined
}

export const exportMarkdown = (items: MemoryItem[], options: ExportOptions): string => {
  const { lang, now } = options
  const zh = lang === 'zh'
  const line = (item: MemoryItem): string => {
    const title = [...(item.sources ?? [])]
      .reverse()
      .map((id) => options.sessionTitle?.(id))
      .find((value) => value)
    const notes = [
      zh ? `记于 ${formatDay(item.createdAt)}` : `learned ${formatDay(item.createdAt)}`,
      ...(item.date ? [zh ? `发生在 ${item.date}` : `happens ${item.date}`] : []),
      ...(title ? [zh ? `来自「${title}」` : `from "${title}"`] : []),
      ...(item.origin === 'user'
        ? [zh ? '你写下的' : 'written by you']
        : item.origin === 'asked'
          ? [zh ? '你要求记住的' : 'you asked for it']
          : []),
      ...(item.status === 'unsure' ? [zh ? '待确认' : 'to confirm'] : []),
      ...(item.sensitive ? [zh ? '敏感' : 'sensitive'] : []),
    ]
    const history = (item.history ?? [])
      .map((entry) =>
        zh
          ? `  - 之前的说法（${formatDay(entry.at)}）：${entry.text}`
          : `  - Earlier wording (${formatDay(entry.at)}): ${entry.text}`
      )
      .join('\n')
    return `- ${item.text}${zh ? '（' : ' ('}${notes.join(zh ? ' · ' : ' · ')}${zh ? '）' : ')'}${
      history ? `\n${history}` : ''
    }`
  }
  const section = (heading: string, list: MemoryItem[]): string => {
    const groups = [
      ...MEMORY_KINDS.map((kind) => ({
        label: KIND_LABELS[lang][kind],
        items: list.filter((item) => item.kind === kind),
      })),
      { label: zh ? '未分类' : 'Unclassified', items: list.filter((item) => !item.kind) },
    ].filter((group) => group.items.length > 0)
    return [
      `## ${heading}`,
      ...groups.map(
        (group) =>
          `### ${group.label}\n${group.items
            .sort((a, b) => a.createdAt - b.createdAt)
            .map(line)
            .join('\n')}`
      ),
    ].join('\n\n')
  }
  const scopes = [...new Set(items.map((item) => item.scope))].sort((a, b) =>
    a === SHARED ? -1 : b === SHARED ? 1 : 0
  )
  const locked = items.filter(isProtected).length
  return `${[
    zh ? '# 鲸喜日记 · 记忆' : '# 鲸喜日记 · Memory',
    zh
      ? `导出于 ${formatDay(now)}，共 ${items.length} 条${locked > 0 ? `（其中 ${locked} 条是你亲手写下或要求记住的）` : ''}。`
      : `Exported on ${formatDay(now)}: ${items.length} ${items.length === 1 ? 'memory' : 'memories'}${locked > 0 ? ` (${locked} written or requested by you)` : ''}.`,
    ...(items.length === 0 ? [zh ? '还没有记忆。' : 'Nothing is remembered yet.'] : []),
    ...scopes.map((scope) => {
      const name = scope === SHARED ? undefined : options.characterName(scope)
      const heading =
        scope === SHARED
          ? zh
            ? '关于你（所有角色都知道）'
            : 'About you (every character knows)'
          : name
            ? zh
              ? `只有${name}知道`
              : `Only ${name} knows`
            : zh
              ? '已删除的角色'
              : 'A deleted character'
      return section(
        heading,
        items.filter((item) => item.scope === scope)
      )
    }),
  ].join('\n\n')}\n`
}
