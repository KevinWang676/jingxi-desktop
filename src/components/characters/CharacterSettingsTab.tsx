import clsx from 'clsx'
import { useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { setAvatar } from '../../services/characters/avatars.js'
import { listRevisions } from '../../services/characters/revisions.js'
import { restoreRevision, updateCharacter } from '../../services/characters/store.js'
import { JINGXI_ID, type Character, type CharacterMode } from '../../services/characters/types.js'
import { formatDividerTime } from '../../services/chat/timeline.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconDownloadOutline16, IconTrashOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { Switch } from '../base/Switch.js'
import { FIELD_LABELS } from './ChangeList.js'
import { DeleteCharacterDialog } from './DeleteCharacterDialog.js'
import { downloadCharacterCard } from './exportFile.js'
import styles from './ProfilePanel.module.css'

const MODES: CharacterMode[] = ['companion', 'story']

/** 修改记录先列出这么多条，其余的点「显示全部」再展开 */
const REVISIONS_SHOWN = 4

/** 选一张图片作为头像；读不了时提示。返回触发文件选择的函数与隐藏的 input。 */
export const useAvatarPicker = (characterId: string) => {
  const ref = useRef<HTMLInputElement>(null)
  const input = (
    <input
      ref={ref}
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif"
      hidden
      onChange={async (event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file && !(await setAvatar(characterId, file))) {
          showToast({ key: 'characterAvatarFailed', type: 'error' })
        }
      }}
    />
  )
  return { pick: () => ref.current?.click(), input }
}

/**
 * 修改记录：档案最近的几次修改（最多 10 次），每条写着时间与动过的部分。
 * 「恢复」把那一次动过的部分改回修改之前的样子；恢复本身也记一笔，可以再恢复回来。
 */
const RevisionList = ({ character }: { character: Character }) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [expanded, setExpanded] = useState(false)
  const [now] = useState(Date.now)
  const entries = listRevisions(character)
  const shown = expanded ? entries : entries.slice(0, REVISIONS_SHOWN)
  const separator = t('builderListSeparator')
  /** 今天的只有钟点，前面补上「今天」；更早的本身带着日期 */
  const when = (at: number) => {
    const text = formatDividerTime(at, now, zh)
    return /^\d{1,2}:\d{2}$/.test(text) ? t('characterRevisionToday', { time: text }) : text
  }

  // 还没改过的档案不摆这一块：等真的有了可以恢复的东西再出现
  if (entries.length === 0) {
    return null
  }
  return (
    <div className={styles.group}>
      <div className={styles.groupTitle}>{t('characterRevisions')}</div>
      <div className={styles.groupHint}>{t('characterRevisionsHint')}</div>
      <ol className={styles.revisions}>
        {shown.map((entry) => {
          const fields = entry.fields
            .map((field) => {
              const label = FIELD_LABELS[field]
              return label ? t(label) : field
            })
            .join(separator)
          return (
            <li key={`${entry.at}-${entry.index}`} className={styles.revision}>
              <div className={styles.revisionMain}>
                <span className={styles.revisionFields} title={fields}>
                  {fields}
                </span>
                <time className={styles.revisionWhen} dateTime={new Date(entry.at).toISOString()}>
                  {when(entry.at)}
                </time>
              </div>
              <button
                type="button"
                className={clsx('jx-link', styles.revisionAction)}
                aria-label={t('characterRevisionRestoreLabel', { fields })}
                onClick={() => {
                  restoreRevision(character.id, entry.index)
                  showToast({ key: 'characterRevisionRestored' })
                }}
              >
                {t('characterRevisionRestore')}
              </button>
            </li>
          )
        })}
      </ol>
      {entries.length > REVISIONS_SHOWN && !expanded ? (
        <button
          type="button"
          className={clsx('jx-link', 'jx-link-quiet', styles.revisionMore)}
          onClick={() => setExpanded(true)}
        >
          {t('characterRevisionsMore', { count: entries.length })}
        </button>
      ) : null}
    </div>
  )
}

/**
 * 档案面板的「设置」页，只留真正要拿主意的几样：与用户的关系模式、写不写日记、导出角色卡、修改记录与删除。
 * 模式是一个问题顶替好几项技术设置：它同时决定用户是谁、角色知道什么、有没有现实的时间与联网。
 * 换头像点面板顶上的头像；原作查证一直开着（拿不准的情节先查再答），不让用户操心。
 */
export const CharacterSettingsTab = ({ character }: { character: Character }) => {
  const t = useTranslate()
  const [deleting, setDeleting] = useState(false)
  const save = (patch: Parameters<typeof updateCharacter>[1]) =>
    updateCharacter(character.id, patch, 'user')

  return (
    <div className={styles.settings}>
      <div className={styles.group}>
        <div className={styles.groupTitle}>{t('characterModeTitle')}</div>
        <div role="radiogroup" aria-label={t('characterModeTitle')} className={styles.modes}>
          {MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={character.mode === mode}
              className={clsx(styles.mode, character.mode === mode && styles.modeActive)}
              onClick={() => save({ mode })}
            >
              <span className={styles.modeName}>
                {t(mode === 'companion' ? 'characterModeCompanion' : 'characterModeStory')}
              </span>
              <span className={styles.modeDescription}>
                {t(
                  mode === 'companion'
                    ? 'characterModeCompanionDescription'
                    : 'characterModeStoryDescription'
                )}
              </span>
            </button>
          ))}
        </div>
        <div className={styles.groupHint}>{t('characterModeHint')}</div>
      </div>

      <div className={styles.group}>
        <div className={styles.switchRow}>
          <div className={styles.switchText}>
            <div className={styles.switchLabel}>{t('characterDiary')}</div>
            <div className={styles.groupHint}>{t('characterDiaryDescription')}</div>
          </div>
          <Switch
            checked={character.diary}
            ariaLabel={t('characterDiary')}
            onChange={(diary) => save({ diary })}
          />
        </div>
      </div>

      <div className={styles.group}>
        <div className={styles.groupTitle}>{t('characterFile')}</div>
        <div className={styles.groupHint}>{t('characterFileDescription')}</div>
        <div className={styles.actions}>
          <Button
            variant="outlined"
            size="m"
            onClick={async () => {
              if (!(await downloadCharacterCard(character.id))) {
                showToast({ key: 'characterExportFailed', type: 'error' })
              }
            }}
          >
            <IconDownloadOutline16 />
            {t('builderExportCard')}
          </Button>
        </div>
      </div>

      <RevisionList character={character} />

      {character.id === JINGXI_ID ? null : (
        <div className={styles.danger}>
          <Button variant="dangerOutlined" size="m" onClick={() => setDeleting(true)}>
            <IconTrashOutline16 />
            {t('characterDelete')}
          </Button>
        </div>
      )}
      {deleting ? (
        <DeleteCharacterDialog character={character} onClose={() => setDeleting(false)} />
      ) : null}
    </div>
  )
}
