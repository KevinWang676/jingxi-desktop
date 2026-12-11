import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { deleteExchange, previewExchangeMemory } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { ForgetMemoryOption } from '../memory/ForgetMemoryOption.js'

/**
 * 删除一轮对话的确认：提问与它的回答（所有版本）从本机的对话文件里彻底移除，之后的对话保留。
 * 这一轮让 AI 记住了什么时，可以一并忘掉。
 */
export const DeleteExchangeDialog = ({
  sessionId,
  messageId,
  onClose,
}: {
  sessionId: string
  messageId: string
  onClose: () => void
}) => {
  const t = useTranslate()
  const [memories] = useState(() => previewExchangeMemory(sessionId, messageId))
  const [forget, setForget] = useState(false)
  const [pending, setPending] = useState(false)
  return (
    <Modal
      title={t('deleteExchangeTitle')}
      onClose={() => {
        if (!pending) {
          onClose()
        }
      }}
      footer={
        <>
          <Button variant="outlined" autoFocus disabled={pending} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={async () => {
              setPending(true)
              const done = await deleteExchange(sessionId, messageId, { forgetMemory: forget })
              setPending(false)
              if (done) {
                onClose()
              } else {
                showToast({ key: 'exchangeDeleteFailed', type: 'error' })
              }
            }}
          >
            {t('delete')}
          </Button>
        </>
      }
    >
      {t('deleteExchangeDescription')}
      <ForgetMemoryOption
        memories={memories}
        checked={forget}
        disabled={pending}
        onChange={setForget}
      />
    </Modal>
  )
}
