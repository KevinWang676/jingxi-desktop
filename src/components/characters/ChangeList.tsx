import clsx from 'clsx'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { describeValue, type FieldChange } from '../../services/characters/builder/card.js'
import { useSettings } from '../../services/settings.js'
import { Checkbox } from '../base/Checkbox.js'
import styles from './CardTools.module.css'

/** 档案各字段在界面上的名字 */
export const FIELD_LABELS: Partial<Record<string, TranslationKey>> = {
  name: 'characterName',
  avatar: 'characterAvatar',
  userNotes: 'cardUserNotes',
  source: 'cardSource',
  mode: 'characterModeTitle',
  diary: 'characterDiary',
  canonCheck: 'characterCanonCheck',
  voice: 'profileTabVoice',
  sources: 'cardSources',
  aliases: 'builderFieldAliases',
  tagline: 'characterTagline',
  tags: 'builderFieldTags',
  basics: 'cardBasics',
  personality: 'cardPersonality',
  speech: 'cardSpeech',
  quotes: 'cardQuotes',
  relationships: 'cardRelationships',
  background: 'cardBackground',
  world: 'cardWorld',
  timeline: 'cardTimeline',
  scene: 'cardScene',
  relationship: 'cardRelationship',
  userPersona: 'cardUserPersona',
  examples: 'cardExamples',
  greeting: 'cardGreeting',
  storyGreeting: 'cardStoryGreeting',
  altGreetings: 'builderFieldAltGreetings',
}

/**
 * 模型提议的改动，逐个字段列出改动前后的内容，每项可以单独勾选是否采纳。
 * 「让 AI 帮我改」与「重新查资料」共用：模型只提议，改不改由用户决定。
 */
export const ChangeList = ({
  changes,
  selected,
  onToggle,
  showOrigin = false,
}: {
  changes: FieldChange[]
  selected: ReadonlySet<string>
  onToggle: (field: string, checked: boolean) => void
  /** 标出采纳后这一项是「来自资料」还是「AI 补全」（重新查资料时） */
  showOrigin?: boolean
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  return (
    <div className={styles.changes}>
      {changes.map((change) => {
        const label = FIELD_LABELS[change.field]
        const before = describeValue(change.before, zh)
        return (
          <section key={change.field} className={styles.change} data-field={change.field}>
            <Checkbox
              checked={selected.has(change.field)}
              onChange={(checked) => onToggle(change.field, checked)}
            >
              <span className={styles.changeLabel}>{label ? t(label) : change.field}</span>
              {showOrigin ? (
                <span
                  className={clsx(
                    'jx-chip',
                    change.origin === 'source' && 'jx-chip-accent',
                    styles.changeOrigin
                  )}
                >
                  {t(change.origin === 'source' ? 'builderOriginSource' : 'builderOriginAi')}
                </span>
              ) : null}
            </Checkbox>
            <div className={styles.sides}>
              <div className={styles.side}>
                <div className={styles.sideLabel}>{t('builderChangeBefore')}</div>
                <div className={styles.sideText}>{before || t('builderChangeEmpty')}</div>
              </div>
              <div className={styles.side} data-after>
                <div className={styles.sideLabel}>{t('builderChangeAfter')}</div>
                <div className={styles.sideText}>{describeValue(change.after, zh)}</div>
              </div>
            </div>
          </section>
        )
      })}
    </div>
  )
}
