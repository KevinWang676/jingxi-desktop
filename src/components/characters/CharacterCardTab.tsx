import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { greetingField, greetingOf, isModified } from '../../services/characters/core.js'
import {
  restoreField,
  updateCharacter,
  type CharacterPatch,
} from '../../services/characters/store.js'
import { LIMITS, type Character } from '../../services/characters/types.js'
import { CardTools } from './CardTools.js'
import { Field, ListField, PhraseField, TextField } from './fields.js'
import { GreetingTools } from './GreetingTools.js'
import styles from './ProfilePanel.module.css'

/**
 * 档案内容改到哪里去。缺省是直接改已保存的角色（档案面板）；
 * 确认新角色时档案还没保存，修改落在草稿上，同时标出每个字段的来历。
 */
export type CardEditor = {
  save: (patch: CharacterPatch) => void
  restore: (field: keyof Character) => void
  /** 不在这里显示的字段（确认页把时间点、场景与扮演的身份放在模式选择旁边） */
  omit?: readonly (keyof Character)[]
  /** 空着的条目怎么提示：照着资料写的档案里，没有来源的内容已经去掉，空处写明「资料里没找到」 */
  emptyHint?: string
}

/** 资料页支持了档案的哪几部分：记录里的名目对应的界面文字 */
const SOURCE_GROUPS = {
  basics: 'cardBasics',
  personality: 'cardPersonality',
  speech: 'cardSpeech',
  quotes: 'cardQuotes',
  relationships: 'cardRelationships',
  background: 'cardBackground',
  world: 'cardWorld',
  timeline: 'cardTimeline',
  scene: 'cardScene',
} as const satisfies Record<string, TranslationKey>

const isSourceGroup = (field: string): field is keyof typeof SOURCE_GROUPS =>
  Object.hasOwn(SOURCE_GROUPS, field)

/** 资料页的站点名（去掉 www.）；地址不合法时为空 */
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/**
 * 档案面板的「档案」页：角色卡的全部内容，一段段可读、可以就地修改。
 * 「我的理解」在最上面——用户最想改的，是自己对这个角色内在的看法，而它优先于其余所有内容。
 * 每个字段的修改都立即保存，从下一条消息起生效。
 */
export const CharacterCardTab = ({
  character,
  editor,
}: {
  character: Character
  editor?: CardEditor
}) => {
  const t = useTranslate()
  const save =
    editor?.save ?? ((patch: CharacterPatch) => updateCharacter(character.id, patch, 'user'))
  /** 字段标题旁的「已修改 · 恢复原样」 */
  const mark = (field: keyof Character) => ({
    modified: isModified(character, field),
    onRestore: () => (editor ? editor.restore(field) : restoreField(character.id, field)),
  })
  const shown = (field: keyof Character) => !editor?.omit?.includes(field)
  const { speech } = character
  const story = character.mode === 'story'

  return (
    <div className={styles.card}>
      {/* 已保存的角色才有：让 AI 帮我改、「未经资料核实」的提示 */}
      {editor ? null : <CardTools character={character} />}
      {/* 「我的理解」是用户自己的话：垫一张便签色的底，和后面由资料写成的部分分开 */}
      <div className={styles.notes}>
        <Field label={t('cardUserNotes')} hint={t('cardUserNotesHint')} {...mark('userNotes')}>
          <TextField
            value={character.userNotes}
            multiline
            maxLength={LIMITS.userNotes}
            placeholder={t('cardUserNotesPlaceholder', { name: character.name })}
            ariaLabel={t('cardUserNotes')}
            onCommit={(userNotes) => save({ userNotes })}
          />
        </Field>
      </div>

      <Field label={t('cardBasics')} {...mark('basics')}>
        <ListField
          items={character.basics}
          columns={[
            { key: 'label', label: t('cardBasicLabel'), maxLength: LIMITS.basicLabel },
            { key: 'value', label: t('cardBasicValue'), maxLength: LIMITS.basicValue },
          ]}
          max={LIMITS.basics}
          empty={{ label: '', value: '' }}
          addLabel={t('cardAdd')}
          emptyHint={editor?.emptyHint}
          onCommit={(basics) => save({ basics })}
        />
      </Field>

      {character.builtin ? null : (
        <Field label={t('cardSource')} {...mark('source')}>
          <div className={styles.pair}>
            <TextField
              value={character.source.title}
              maxLength={LIMITS.sourceTitle}
              placeholder={t('cardSourceTitlePlaceholder')}
              ariaLabel={t('cardSourceTitle')}
              onCommit={(title) => save({ source: { ...character.source, title: title.trim() } })}
            />
            <TextField
              value={character.source.medium}
              maxLength={LIMITS.sourceMedium}
              placeholder={t('cardSourceMediumPlaceholder')}
              ariaLabel={t('cardSourceMedium')}
              onCommit={(medium) =>
                save({ source: { ...character.source, medium: medium.trim() } })
              }
            />
          </div>
        </Field>
      )}

      <Field label={t('cardPersonality')} {...mark('personality')}>
        <TextField
          value={character.personality}
          multiline
          maxLength={LIMITS.personality}
          placeholder={t('cardPersonalityPlaceholder')}
          ariaLabel={t('cardPersonality')}
          onCommit={(personality) => save({ personality })}
        />
      </Field>

      <Field label={t('cardSpeech')} {...mark('speech')}>
        <TextField
          value={speech.style}
          multiline
          maxLength={LIMITS.speechStyle}
          placeholder={t('cardSpeechStylePlaceholder')}
          ariaLabel={t('cardSpeech')}
          onCommit={(style) => save({ speech: { ...speech, style } })}
        />
        <div className={styles.inline}>
          <span className={styles.inlineLabel}>{t('cardSelfReference')}</span>
          <TextField
            value={speech.selfReference}
            maxLength={LIMITS.speechShort}
            placeholder={t('cardSelfReferencePlaceholder')}
            ariaLabel={t('cardSelfReference')}
            onCommit={(selfReference) =>
              save({ speech: { ...speech, selfReference: selfReference.trim() } })
            }
          />
        </div>
        <div className={styles.inline}>
          <span className={styles.inlineLabel}>{t('cardUserAddress')}</span>
          <TextField
            value={speech.userAddress}
            maxLength={LIMITS.speechShort}
            placeholder={t('cardUserAddressPlaceholder')}
            ariaLabel={t('cardUserAddress')}
            onCommit={(userAddress) =>
              save({ speech: { ...speech, userAddress: userAddress.trim() } })
            }
          />
        </div>
        <div className={styles.subLabel}>{t('cardCatchphrases')}</div>
        <PhraseField
          values={speech.catchphrases}
          max={LIMITS.catchphrases}
          maxLength={LIMITS.catchphrase}
          label={t('cardCatchphrase')}
          addLabel={t('cardAdd')}
          emptyHint={editor?.emptyHint}
          onCommit={(catchphrases) => save({ speech: { ...speech, catchphrases } })}
        />
      </Field>

      <Field label={t('cardQuotes')} hint={t('cardQuotesHint')} {...mark('quotes')}>
        <ListField
          items={character.quotes}
          columns={[
            {
              key: 'text',
              label: t('cardQuoteText'),
              maxLength: LIMITS.quoteText,
              wide: true,
              kai: true,
            },
            {
              key: 'context',
              label: t('cardQuoteContext'),
              maxLength: LIMITS.quoteContext,
              wide: true,
            },
          ]}
          max={LIMITS.quotes}
          empty={{ text: '', context: '' }}
          addLabel={t('cardAdd')}
          emptyHint={editor?.emptyHint}
          variant="quotes"
          onCommit={(quotes) => save({ quotes })}
        />
      </Field>

      <Field label={t('cardExamples')} hint={t('cardExamplesHint')} {...mark('examples')}>
        <ListField
          items={character.examples}
          columns={[
            {
              key: 'user',
              label: t('cardExampleUser'),
              maxLength: LIMITS.exampleText,
              wide: true,
              showLabel: true,
            },
            {
              key: 'character',
              label: character.name,
              maxLength: LIMITS.exampleText,
              wide: true,
              showLabel: true,
              kai: true,
            },
          ]}
          max={LIMITS.examples}
          empty={{ user: '', character: '' }}
          addLabel={t('cardAdd')}
          emptyHint={editor?.emptyHint}
          variant="dialogue"
          onCommit={(examples) => save({ examples })}
        />
      </Field>

      <Field label={t('cardRelationships')} {...mark('relationships')}>
        <ListField
          items={character.relationships}
          columns={[
            { key: 'name', label: t('cardRelationName'), maxLength: LIMITS.relationName },
            { key: 'relation', label: t('cardRelationKind'), maxLength: LIMITS.relationText },
            {
              key: 'address',
              label: t('cardRelationAddress'),
              maxLength: LIMITS.relationText,
              showLabel: true,
              optional: true,
            },
            {
              key: 'attitude',
              label: t('cardRelationAttitude'),
              maxLength: LIMITS.relationAttitude,
              wide: true,
              showLabel: true,
              optional: true,
            },
          ]}
          max={LIMITS.relationships}
          empty={{ name: '', relation: '', address: '', attitude: '' }}
          addLabel={t('cardAdd')}
          emptyHint={editor?.emptyHint}
          variant="people"
          onCommit={(relationships) => save({ relationships })}
        />
      </Field>

      <Field label={t('cardBackground')} {...mark('background')}>
        <TextField
          value={character.background}
          multiline
          maxLength={LIMITS.background}
          placeholder={t('cardBackgroundPlaceholder')}
          ariaLabel={t('cardBackground')}
          onCommit={(background) => save({ background })}
        />
      </Field>

      <Field label={t('cardWorld')} {...mark('world')}>
        <TextField
          value={character.world}
          multiline
          maxLength={LIMITS.world}
          placeholder={t('cardWorldPlaceholder')}
          ariaLabel={t('cardWorld')}
          onCommit={(world) => save({ world })}
        />
      </Field>

      {shown('timeline') ? (
        <Field label={t('cardTimeline')} hint={t('cardTimelineHint')} {...mark('timeline')}>
          <TextField
            value={character.timeline}
            multiline
            maxLength={LIMITS.timeline}
            placeholder={t('cardTimelinePlaceholder')}
            ariaLabel={t('cardTimeline')}
            onCommit={(timeline) => save({ timeline })}
          />
        </Field>
      ) : null}

      <Field
        label={t('cardRelationship')}
        hint={t('cardRelationshipHint')}
        {...mark('relationship')}
      >
        <TextField
          value={character.relationship}
          multiline
          maxLength={LIMITS.relationship}
          placeholder={t('cardRelationshipPlaceholder')}
          ariaLabel={t('cardRelationship')}
          onCommit={(relationship) => save({ relationship })}
        />
      </Field>

      {story && shown('userPersona') ? (
        <>
          <Field
            label={t('cardUserPersona')}
            hint={t('cardUserPersonaHint')}
            {...mark('userPersona')}
          >
            <TextField
              value={character.userPersona}
              multiline
              maxLength={LIMITS.userPersona}
              placeholder={t('cardUserPersonaPlaceholder')}
              ariaLabel={t('cardUserPersona')}
              onCommit={(userPersona) => save({ userPersona })}
            />
          </Field>
          <Field label={t('cardScene')} hint={t('cardSceneHint')} {...mark('scene')}>
            <TextField
              value={character.scene}
              multiline
              maxLength={LIMITS.scene}
              placeholder={t('cardScenePlaceholder')}
              ariaLabel={t('cardScene')}
              onCommit={(scene) => save({ scene })}
            />
          </Field>
        </>
      ) : null}

      {/* 两种模式各有开场：这里显示并修改此刻模式的那一段。换一个开场白的工具只管平常的开场白 */}
      <Field
        label={t(story ? 'cardStoryGreeting' : 'cardGreeting')}
        hint={t(story ? 'cardStoryGreetingHint' : 'cardGreetingHint')}
        {...mark(greetingField(character))}
      >
        <TextField
          value={greetingOf(character)}
          multiline
          maxLength={LIMITS.greeting}
          placeholder={t(story ? 'cardStoryGreetingPlaceholder' : 'cardGreetingPlaceholder')}
          ariaLabel={t(story ? 'cardStoryGreeting' : 'cardGreeting')}
          onCommit={(greeting) => save(story ? { storyGreeting: greeting } : { greeting })}
        />
        {editor || story ? null : <GreetingTools character={character} />}
      </Field>

      {character.sources.length > 0 ? (
        <Field label={t('cardSources')}>
          <ol className={styles.sources}>
            {character.sources.map((source) => (
              <li key={source.url}>
                <a href={source.url} target="_blank" rel="noreferrer">
                  {source.title || source.url}
                </a>
                <span className={styles.sourceMeta}>
                  {hostOf(source.url)}
                  {source.fields?.length
                    ? ` · ${source.fields
                        .map((field) => (isSourceGroup(field) ? t(SOURCE_GROUPS[field]) : ''))
                        .filter(Boolean)
                        .join(t('builderListSeparator'))}`
                    : ''}
                </span>
              </li>
            ))}
          </ol>
        </Field>
      ) : null}
    </div>
  )
}
