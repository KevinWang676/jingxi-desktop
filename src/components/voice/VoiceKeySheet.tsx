import { useEffect, useRef, useState } from 'react'
import { WEBSITE_REGISTER_URL } from '../../../desktop/builtin.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { desktop } from '../../services/desktop.js'
import { verifyAndSaveKey } from '../../services/keyStatus.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { keyErrorMessage } from '../onboarding/Onboarding.js'
import styles from './Voice.module.css'
import { closeVoiceKeySheet } from './voiceUiState.js'

/**
 * 「声音需要鲸喜密钥」：用别的模型服务聊天、没有鲸喜密钥的用户第一次点朗读时出现。
 * 声音只有鲸喜自己的服务能用，这里给两条路：去官网免费领取，或把已经复制好的密钥粘贴进来。
 */
export const VoiceKeySheet = () => {
  const t = useTranslate()
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState<TranslationKey | null>(null)
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  /** 剪贴板里是一段像密钥的文字才会交给界面（见主进程的 key:paste）；验证通过后保存 */
  const paste = async () => {
    const key = await desktop?.key.paste().catch(() => null)
    if (!key) {
      setError('keyPasteEmpty')
      return
    }
    const controller = new AbortController()
    request.current = controller
    setVerifying(true)
    setError(null)
    try {
      await verifyAndSaveKey(key, controller.signal)
      closeVoiceKeySheet()
      showToast({ key: 'voiceKeySaved' })
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(keyErrorMessage(failure))
      }
    } finally {
      if (request.current === controller) {
        request.current = null
        setVerifying(false)
      }
    }
  }

  return (
    <Modal
      title={t('voiceNeedsKeyTitle')}
      closable
      onClose={closeVoiceKeySheet}
      footer={
        <>
          <Button
            variant="outlined"
            role="link"
            onClick={() => window.open(WEBSITE_REGISTER_URL, '_blank', 'noreferrer')}
          >
            {t('voiceNeedsKeyGet')}
          </Button>
          <Button autoFocus disabled={verifying} onClick={() => void paste()}>
            {t(verifying ? 'apiKeyVerifying' : 'voiceNeedsKeyPaste')}
          </Button>
        </>
      }
    >
      {t('voiceNeedsKeyDescription')}
      {error ? (
        <div className={styles.sheetError} role="alert">
          {t(error)}
        </div>
      ) : null}
    </Modal>
  )
}
