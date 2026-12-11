import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { resolveCharacterId } from '../../services/characters/core.js'
import { deleteCharacter, useCharacters } from '../../services/characters/store.js'
import type { Character } from '../../services/characters/types.js'
import { useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { Checkbox } from '../base/Checkbox.js'
import { formatCount } from '../../utils/format.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { downloadCharacterCard } from './exportFile.js'
import styles from './DeleteCharacterDialog.module.css'

/**
 * 删除角色的确认：档案从这台电脑上永久删除。它的对话可以一并删除（默认勾选），
 * 不删的话会归到鲸喜名下继续保留。删除前可以先导出一份角色文件。
 */
export const DeleteCharacterDialog = ({
  character,
  onClose,
}: {
  character: Character
  onClose: () => void
}) => {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const [deleteChats, setDeleteChats] = useState(true)
  const known = useCharacters((state) => state.characters)
  const chatCount = useChatStore(
    (state) =>
      state.sessions.filter(
        (session) =>
          resolveCharacterId(session.characterId, (id) => known.some((item) => item.id === id)) ===
          character.id
      ).length
  )

  return (
    <Modal
      title={t('characterDeleteTitle', { name: character.name })}
      onClose={() => {
        if (!pending) {
          onClose()
        }
      }}
      footer={
        <>
          <Button
            variant="quiet"
            className={styles.export}
            disabled={pending}
            onClick={async () => {
              if (!(await downloadCharacterCard(character.id))) {
                showToast({ key: 'characterExportFailed', type: 'error' })
              }
            }}
          >
            {t('characterExportFirst')}
          </Button>
          <Button variant="outlined" autoFocus disabled={pending} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={async () => {
              setPending(true)
              try {
                if (await deleteCharacter(character.id, { deleteChats })) {
                  onClose()
                } else {
                  showToast({ key: 'characterDeleteFailed', type: 'error' })
                }
              } finally {
                setPending(false)
              }
            }}
          >
            {t('delete')}
          </Button>
        </>
      }
    >
      {t('characterDeleteDescription')}
      {chatCount > 0 ? (
        <Checkbox
          className={styles.option}
          checked={deleteChats}
          disabled={pending}
          onChange={setDeleteChats}
        >
          {t('characterDeleteChats', { count: formatCount(chatCount) })}
        </Checkbox>
      ) : null}
      {chatCount > 0 && !deleteChats ? (
        <div className={styles.note}>{t('characterDeleteKeepChats')}</div>
      ) : null}
    </Modal>
  )
}
