import clsx from 'clsx'
import { useEffect, useMemo, useRef } from 'react'
import { useTranslate } from '../../../i18n/index.js'
import { isModified } from '../../../services/characters/core.js'
import {
  closeBuilder,
  dismissCardInstructions,
  finishDraft,
  patchDraft,
  restoreDraftField,
  setDraftAvatar,
  setDraftMode,
  useBuilder,
  type ReviewDraft,
} from '../../../services/characters/builder/session.js'
import { LIMITS, type Character, type CharacterMode } from '../../../services/characters/types.js'
import { Button } from '../../base/Button.js'
import { showToast } from '../../base/toastState.js'
import { closeMobileSider } from '../../sider/mobileSiderState.js'
import { CharacterAvatar } from '../CharacterAvatar.js'
import { CharacterCardTab, type CardEditor } from '../CharacterCardTab.js'
import { Field, TextField } from '../fields.js'
import panel from '../ProfilePanel.module.css'
import styles from './CharacterBuilder.module.css'

const MODES: CharacterMode[] = ['companion', 'story']

/** 这几项放在「TA 和我」里、紧挨着模式的选择，档案正文里不再重复 */
const OMIT: readonly (keyof Character)[] = ['timeline', 'userPersona', 'scene']

const EDITOR: CardEditor = {
  save: patchDraft,
  restore: restoreDraftField,
  omit: OMIT,
}

/** 还没保存的头像：选好的图片先以临时地址显示 */
const DraftAvatar = ({ draft }: { draft: ReviewDraft }) => {
  const url = useMemo(
    () => (draft.avatar ? URL.createObjectURL(draft.avatar) : null),
    [draft.avatar]
  )
  useEffect(
    () => () => {
      if (url) {
        URL.revokeObjectURL(url)
      }
    },
    [url]
  )
  return url ? (
    <img className={styles.avatarImage} src={url} alt="" draggable={false} />
  ) : (
    <CharacterAvatar character={{ name: draft.character.name, avatar: null }} size={72} />
  )
}

/**
 * 确认档案：看一眼、选一下，然后开始聊天。
 * 从上到下：头像与名字（名字下面一行换头像）→ 这份档案是怎么来的（查了几次资料、哪些没核实）→
 * 「TA 和我」：唯一需要用户拿主意的选择，放在长长的档案前面 → 档案正文（「我的理解」在最前，
 * 每一段点进去就能改；资料来源列在末尾）→ 声音（之后再加）。
 * 什么都不改也可以直接点「开始聊天」：按钮一直在页面底部。角色到那时才创建；取消就什么都不留下。
 */
export const BuilderReview = () => {
  const t = useTranslate()
  const draft = useBuilder((state) => state.draft)
  const saving = useBuilder((state) => state.saving)
  const fileRef = useRef<HTMLInputElement>(null)
  if (!draft) {
    return null
  }
  const { character, stats } = draft
  const story = character.mode === 'story'
  // 照着资料写的档案，没有来源的内容已经去掉：空着的地方写明是资料里没有，而不是只剩一个标题
  const editor =
    draft.kind === 'canon' ? { ...EDITOR, emptyHint: t('builderEmptyFromSources') } : EDITOR
  const mark = (field: keyof Character) => ({
    modified: isModified(character, field),
    onRestore: () => restoreDraftField(field),
  })

  const start = async () => {
    if (await finishDraft()) {
      closeMobileSider()
    } else {
      showToast({ key: 'builderSaveFailed', type: 'error' })
    }
  }

  return (
    <>
      <div className={styles.scroll}>
        <div className={styles.review}>
          <article className={clsx(styles.sheet, styles.reviewSheet)}>
            <div className={styles.identity}>
              <button
                type="button"
                className={styles.avatarButton}
                aria-label={t('characterAvatarChange')}
                onClick={() => fileRef.current?.click()}
              >
                <DraftAvatar draft={draft} />
              </button>
              <div className={styles.identityText}>
                <TextField
                  className={styles.name}
                  value={character.name}
                  maxLength={LIMITS.name}
                  ariaLabel={t('characterName')}
                  onCommit={(name) => patchDraft({ name: name.trim() })}
                />
                <TextField
                  className={styles.tagline}
                  value={character.tagline}
                  maxLength={LIMITS.tagline}
                  placeholder={t('characterTaglinePlaceholder')}
                  ariaLabel={t('characterTagline')}
                  onCommit={(tagline) => patchDraft({ tagline: tagline.trim() })}
                />
                <div className={styles.avatarActions}>
                  <button
                    type="button"
                    className={clsx('jx-link', styles.link)}
                    onClick={() => fileRef.current?.click()}
                  >
                    {t(draft.avatar ? 'characterAvatarChange' : 'builderAvatarPick')}
                  </button>
                  {draft.avatar ? (
                    <button
                      type="button"
                      className={clsx('jx-link', styles.link)}
                      onClick={() => setDraftAvatar(null)}
                    >
                      {t('builderAvatarMonogram')}
                    </button>
                  ) : (
                    <span>{t('builderAvatarHint')}</span>
                  )}
                </div>
              </div>
            </div>

            {stats ? (
              <div className={styles.stats}>
                {t('builderStats', stats)}
                {draft.droppedQuotes > 0
                  ? t('builderDroppedQuotes', { count: draft.droppedQuotes })
                  : ''}
              </div>
            ) : null}
            {character.unverified ? (
              <div className={styles.notice} role="status">
                <strong>{t('builderUnverified')}</strong>
                {t('builderUnverifiedDescription')}
              </div>
            ) : null}
            {draft.cardInstructions ? (
              <div className={styles.notice} role="status">
                <strong>{t('builderCardInstructions')}</strong>
                {t('builderCardInstructionsDescription')}
                <pre className={styles.instructions}>{draft.cardInstructions}</pre>
                <button
                  type="button"
                  className={clsx('jx-link', styles.link)}
                  onClick={dismissCardInstructions}
                >
                  {t('builderCardInstructionsDismiss')}
                </button>
              </div>
            ) : null}
            {character.creatorNotes ? (
              <div className={clsx(styles.notice, styles.plainNotice)}>
                <strong>{t('builderCreatorNotes')}</strong>
                <div className={styles.creatorNotes}>{character.creatorNotes}</div>
              </div>
            ) : null}

            <section className={styles.choice}>
              <h2 className={styles.choiceTitle}>{t('characterModeTitle')}</h2>
              <div role="radiogroup" aria-label={t('characterModeTitle')} className={styles.modes}>
                {MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={character.mode === mode}
                    className={clsx(panel.mode, character.mode === mode && panel.modeActive)}
                    onClick={() => setDraftMode(mode)}
                  >
                    <span className={panel.modeName}>
                      {t(mode === 'companion' ? 'characterModeCompanion' : 'characterModeStory')}
                    </span>
                    <span className={panel.modeDescription}>
                      {t(
                        mode === 'companion'
                          ? 'characterModeCompanionDescription'
                          : 'characterModeStoryDescription'
                      )}
                    </span>
                  </button>
                ))}
              </div>
              {story ? (
                <Field
                  label={t('builderUserPersona')}
                  hint={t('cardUserPersonaHint')}
                  {...mark('userPersona')}
                >
                  <TextField
                    value={character.userPersona}
                    multiline
                    maxLength={LIMITS.userPersona}
                    placeholder={t('cardUserPersonaPlaceholder')}
                    ariaLabel={t('builderUserPersona')}
                    onCommit={(userPersona) => patchDraft({ userPersona })}
                  />
                </Field>
              ) : null}
              <Field label={t('cardTimeline')} hint={t('cardTimelineHint')} {...mark('timeline')}>
                <TextField
                  value={character.timeline}
                  multiline
                  maxLength={LIMITS.timeline}
                  placeholder={t('cardTimelinePlaceholder')}
                  ariaLabel={t('cardTimeline')}
                  onCommit={(timeline) => patchDraft({ timeline })}
                />
              </Field>
              {story ? (
                <Field label={t('cardScene')} hint={t('cardSceneHint')} {...mark('scene')}>
                  <TextField
                    value={character.scene}
                    multiline
                    maxLength={LIMITS.scene}
                    placeholder={t('cardScenePlaceholder')}
                    ariaLabel={t('cardScene')}
                    onCommit={(scene) => patchDraft({ scene })}
                  />
                </Field>
              ) : null}
            </section>

            <section className={styles.choice}>
              <h2 className={styles.choiceTitle}>{t('profileTabCard')}</h2>
              <CharacterCardTab character={character} editor={editor} />
            </section>

            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) {
                  setDraftAvatar(file)
                }
              }}
            />

            <section className={styles.choice}>
              <h2 className={styles.choiceTitle}>{t('profileTabVoice')}</h2>
              <div className={styles.choiceHint}>{t('builderVoiceLater')}</div>
            </section>
          </article>
        </div>
      </div>
      <div className={styles.footer}>
        <div className={styles.footerInner}>
          <span className={styles.footerHint}>{t('builderReviewHint')}</span>
          <Button variant="quiet" disabled={saving} onClick={closeBuilder}>
            {t('cancel')}
          </Button>
          <Button disabled={saving || !character.name} onClick={() => void start()}>
            {t('builderStart')}
          </Button>
        </div>
      </div>
    </>
  )
}
