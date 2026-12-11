import clsx from 'clsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16, IconPlusOutline16 } from '../base/icons.js'
import styles from './fields.module.css'

/**
 * 档案面板里「就地编辑」的字段：平时看起来就是一段文字，点进去直接改，离开输入框时保存。
 * 没有单独的「编辑模式」和「保存」按钮——改设定应该像改笔记一样随手。
 */

/** 刚发生的变化：flag 由假变真后的几秒内为 true，用来给「已修改」上一会儿金色 */
const JUST_CHANGED_MS = 4000
const useJustChanged = (flag: boolean) => {
  const [recent, setRecent] = useState(false)
  const previous = useRef(flag)
  useEffect(() => {
    if (flag && !previous.current) {
      setRecent(true)
    }
    previous.current = flag
  }, [flag])
  useEffect(() => {
    if (!recent) {
      return
    }
    const timer = setTimeout(() => setRecent(false), JUST_CHANGED_MS)
    return () => clearTimeout(timer)
  }, [recent])
  return recent && flag
}

/**
 * 一个字段：标题、可选的说明，改过的字段多一个「已修改 · 恢复原样」，下面是内容。
 * 内容的来历（来自资料还是 AI 补全）不在每个字段上标：资料来源列在档案末尾，生成时也说明了查过哪些。
 */
export const Field = ({
  label,
  hint,
  modified = false,
  onRestore,
  children,
}: {
  label: string
  hint?: string
  /** 用户改过、且留有原样可以恢复 */
  modified?: boolean
  onRestore?: () => void
  children: ReactNode
}) => {
  const t = useTranslate()
  const justChanged = useJustChanged(modified)
  return (
    <section className={styles.field}>
      <div className={styles.fieldHead}>
        <span className={styles.fieldLabel}>{label}</span>
        {modified ? (
          <span className={styles.marks}>
            {/* 刚改完的几秒是金色，之后回到安静的灰 */}
            <span className={clsx('jx-chip', styles.mark, justChanged && 'jx-chip-gold')}>
              {t('characterFieldModified')}
            </span>
            {onRestore ? (
              <button type="button" className="jx-link jx-link-quiet" onClick={onRestore}>
                {t('characterFieldRestore')}
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      {hint ? <div className={styles.fieldHint}>{hint}</div> : null}
      {children}
    </section>
  )
}

const fitHeight = (element: HTMLTextAreaElement) => {
  element.style.height = 'auto'
  element.style.height = `${element.scrollHeight}px`
}

/**
 * 一段可以就地修改的文字。失焦时提交（内容有变化才提交）；单行的按回车提交，Esc 放弃这次修改。
 * 平时显示的始终是档案里的值：提交被拒绝（如把名字清空）时自动回到原样。
 */
export const TextField = ({
  value,
  onCommit,
  multiline = false,
  maxLength,
  placeholder,
  ariaLabel,
  className,
}: {
  value: string
  onCommit: (value: string) => void
  multiline?: boolean
  maxLength: number
  placeholder?: string
  ariaLabel: string
  className?: string
}) => {
  const [draft, setDraft] = useState<string | null>(null)
  const ref = useRef<HTMLTextAreaElement>(null)
  const shown = draft ?? value

  // 高度跟随内容：没有内部滚动条，读起来就是一段正文
  useLayoutEffect(() => {
    const element = ref.current
    if (element) {
      fitHeight(element)
    }
  }, [shown])
  // 宽度变了（面板从侧栏变成底部的一页、窗口缩放、文字大小改变）文字会重新折行：高度跟着重算
  useEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    let width = element.clientWidth
    const observer = new ResizeObserver(() => {
      if (element.clientWidth !== width) {
        width = element.clientWidth
        fitHeight(element)
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const commit = () => {
    if (draft !== null && draft.trim() !== value) {
      onCommit(draft)
    }
    setDraft(null)
  }

  return (
    <textarea
      ref={ref}
      className={clsx(styles.text, className)}
      value={shown}
      rows={1}
      maxLength={maxLength}
      placeholder={placeholder}
      aria-label={ariaLabel}
      spellCheck={false}
      onChange={(event) =>
        setDraft(multiline ? event.target.value : event.target.value.replace(/\n/g, ' '))
      }
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) {
          return
        }
        if (event.key === 'Escape') {
          // 只放弃这次修改，不关闭面板或弹窗
          event.stopPropagation()
          setDraft(null)
          event.currentTarget.blur()
        } else if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
    />
  )
}

export type Column<T> = {
  key: keyof T & string
  label: string
  maxLength: number
  /** 占满一行（较长的内容），否则与其他短栏并排 */
  wide?: boolean
  /** 栏名写在内容前面（示例对话里是谁在说、身边的人的「称呼」）；缺省只作为占位文字与读屏名称 */
  showLabel?: boolean
  /** 用楷体：角色自己说的话 */
  kai?: boolean
  /** 可有可无的一栏（身边的人的「称呼」「态度」）：空着时收起，正在编辑这一条时才出现 */
  optional?: boolean
}

/** 一组条目的排法：pairs 名目与内容并排；quotes 一句话加出处；dialogue 一问一答；people 身边的人；phrases 一行一句 */
export type ListVariant = 'pairs' | 'quotes' | 'dialogue' | 'people' | 'phrases'

/**
 * 一组条目（基本信息、人际关系、原作台词、示例对话）：每条若干栏，可以增删。
 * 正在填写的空行只留在界面上；离开输入框时把整组交给档案，空行由档案的校验去掉。
 */
export const ListField = <T extends Record<string, string>>({
  items,
  columns,
  max,
  empty,
  addLabel,
  emptyHint,
  variant = 'pairs',
  onCommit,
}: {
  items: T[]
  columns: Column<T>[]
  max: number
  variant?: ListVariant
  /** 新增一行时的空条目 */
  empty: T
  addLabel: string
  /** 一条都没有时「添加」换成这句（如「资料里没找到，点此补充」），栏名在前的空格子里也显示它 */
  emptyHint?: string
  onCommit: (items: T[]) => void
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(items)
  const [source, setSource] = useState(items)
  // 档案里的值变了（保存后的校验结果、恢复原样、别处的修改）就以它为准
  if (source !== items) {
    setSource(items)
    setDraft(items)
  }
  const update = (index: number, key: string, value: string) =>
    setDraft((rows) => rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)))

  return (
    <div className={styles.list} data-variant={variant}>
      {draft.map((row, index) => (
        <div key={index} className={styles.row}>
          <div className={styles.rowFields}>
            {columns.map((column) => (
              <label
                key={column.key}
                className={clsx(
                  styles.cell,
                  column.wide && styles.cellWide,
                  column.optional && !row[column.key] && styles.cellQuiet
                )}
              >
                <span className={column.showLabel ? styles.cellLabel : 'jx-sr-only'}>
                  {column.label}
                </span>
                <TextField
                  value={row[column.key]}
                  multiline={column.wide}
                  maxLength={column.maxLength}
                  // 栏名写在前面的格子空着时，栏名后面不能什么都没有：写一句「点此填写」
                  placeholder={column.showLabel ? (emptyHint ?? t('cardEmptyCell')) : column.label}
                  ariaLabel={column.label}
                  className={clsx(styles.cellInput, column.kai && styles.kai)}
                  onCommit={(value) => {
                    const next = draft.map((item, i) =>
                      i === index ? { ...item, [column.key]: value.trim() } : item
                    )
                    update(index, column.key, value.trim())
                    onCommit(next)
                  }}
                />
              </label>
            ))}
          </div>
          <button
            type="button"
            className={styles.remove}
            aria-label={t('delete')}
            onClick={() => {
              const next = draft.filter((_, i) => i !== index)
              setDraft(next)
              onCommit(next)
            }}
          >
            <IconCloseOutline16 />
          </button>
        </div>
      ))}
      {draft.length < max ? (
        <button
          type="button"
          className={styles.add}
          onClick={() => setDraft((rows) => [...rows, { ...empty }])}
        >
          <IconPlusOutline16 />
          {draft.length === 0 && emptyHint ? emptyHint : addLabel}
        </button>
      ) : null}
    </div>
  )
}

/** 一组短语（口头禅、别名）：每条一行，可以增删 */
export const PhraseField = ({
  values,
  max,
  maxLength,
  label,
  addLabel,
  emptyHint,
  onCommit,
}: {
  values: string[]
  max: number
  maxLength: number
  label: string
  addLabel: string
  emptyHint?: string
  onCommit: (values: string[]) => void
}) => {
  // 条目数组的引用要稳定：ListField 以引用是否变化判断档案里的值有没有变
  const items = useMemo(() => values.map((text) => ({ text })), [values])
  return (
    <ListField
      items={items}
      columns={[{ key: 'text', label, maxLength, kai: true }]}
      max={max}
      empty={{ text: '' }}
      addLabel={addLabel}
      emptyHint={emptyHint}
      variant="phrases"
      onCommit={(rows) => onCommit(rows.map((row) => row.text).filter(Boolean))}
    />
  )
}
