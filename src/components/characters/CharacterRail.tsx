import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { orderCharacters, resolveCharacterId } from '../../services/characters/core.js'
import {
  duplicateCharacter,
  JINGXI_ID,
  useCharacters,
  type Character,
} from '../../services/characters/store.js'
import { openCharacter, useChatStore } from '../../services/chat/store.js'
import { ContextMenu } from '../base/ContextMenu.js'
import {
  IconCardOutline16,
  IconCopyOutline16,
  IconDownloadOutline16,
  IconPlusOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { Tooltip } from '../base/Tooltip.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'
import { CharacterAvatar } from './CharacterAvatar.js'
import { DeleteCharacterDialog } from './DeleteCharacterDialog.js'
import { downloadCharacterCard } from './exportFile.js'
import { NewCharacterDialog } from './NewCharacterDialog.js'
import { openProfilePanel } from './profilePanelState.js'
import styles from './CharacterRail.module.css'

/**
 * 角色栏：最左侧一列头像，鲸喜固定在最上面，其余按最近聊过的排列，末尾的 + 新建角色。
 * 只有鲸喜时，一个头像加一个 + 就是创建第二个角色的邀请。右键菜单：角色档案、复制、导出、删除。
 */
export const CharacterRail = () => {
  const t = useTranslate()
  const characters = useCharacters((state) => state.characters)
  const selectedId = useCharacters((state) => state.selectedId)
  const sessions = useChatStore((state) => state.sessions)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<Character | null>(null)
  const [menu, setMenu] = useState<{ character: Character; x: number; y: number } | null>(null)

  const ordered = useMemo(() => {
    const known = new Set(characters.map((item) => item.id))
    const lastChat = new Map<string, number>()
    for (const session of sessions) {
      const id = resolveCharacterId(session.characterId, known)
      lastChat.set(id, Math.max(lastChat.get(id) ?? 0, session.updatedAt))
    }
    return orderCharacters(characters, lastChat)
  }, [characters, sessions])

  const select = (id: string) => {
    openCharacter(id)
    closeMobileSider()
  }

  return (
    <nav className={styles.rail} aria-label={t('characterRailLabel')}>
      <div className={styles.list}>
        {ordered.map((character) => (
          <Tooltip key={character.id} content={character.name} placement="bottom">
            <button
              type="button"
              className={clsx(styles.item, character.id === selectedId && styles.active)}
              aria-label={character.name}
              aria-current={character.id === selectedId ? 'true' : undefined}
              onClick={() => select(character.id)}
              onContextMenu={(event) => {
                event.preventDefault()
                setMenu({ character, x: event.clientX, y: event.clientY })
              }}
            >
              <CharacterAvatar character={character} size={40} />
            </button>
          </Tooltip>
        ))}
        <Tooltip content={t('characterNew')} placement="bottom">
          <button
            type="button"
            className={clsx(styles.item, styles.add)}
            aria-label={t('characterNew')}
            onClick={() => setCreating(true)}
          >
            <span className={styles.addMark}>
              <IconPlusOutline16 />
            </span>
          </button>
        </Tooltip>
      </div>
      {menu ? (
        <ContextMenu
          point={menu}
          onClose={() => setMenu(null)}
          options={[
            {
              key: 'profile',
              label: t('characterProfile'),
              icon: <IconCardOutline16 />,
              onSelect: () => {
                select(menu.character.id)
                openProfilePanel('card')
              },
            },
            {
              key: 'duplicate',
              label: t('characterDuplicate'),
              icon: <IconCopyOutline16 />,
              onSelect: () => {
                const copy = duplicateCharacter(menu.character.id, t('characterCopySuffix'))
                if (copy) {
                  select(copy.id)
                }
              },
            },
            {
              key: 'export',
              label: t('characterExport'),
              icon: <IconDownloadOutline16 />,
              onSelect: async () => {
                if (!(await downloadCharacterCard(menu.character.id))) {
                  showToast({ key: 'characterExportFailed', type: 'error' })
                }
              },
            },
            ...(menu.character.id === JINGXI_ID
              ? []
              : [
                  {
                    key: 'delete',
                    label: t('characterDelete'),
                    icon: <IconTrashOutline16 />,
                    danger: true,
                    onSelect: () => setDeleting(menu.character),
                  },
                ]),
          ]}
        />
      ) : null}
      {creating ? <NewCharacterDialog onClose={() => setCreating(false)} /> : null}
      {deleting ? (
        <DeleteCharacterDialog character={deleting} onClose={() => setDeleting(null)} />
      ) : null}
    </nav>
  )
}
