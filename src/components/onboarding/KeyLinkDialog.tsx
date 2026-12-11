import { useEffect, useRef, useState } from 'react'
import { maskKey } from '../../../desktop/builtin.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { desktop } from '../../services/desktop.js'
import { verifyAndSaveKey } from '../../services/keyStatus.js'
import { useBuiltinKeySaved } from '../../services/providers.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { keyErrorMessage } from './Onboarding.js'
import styles from './KeyLinkDialog.module.css'

/**
 * 官网的「在鲸喜中打开」把密钥通过 jingxi://key/… 链接交给应用。链接谁都能构造，
 * 所以不直接保存：先把密钥的头尾几位给用户看（中间打码），确认是自己那一把再验证并保存。
 */
export const KeyLinkDialog = () => {
  const t = useTranslate()
  const saved = useBuiltinKeySaved()
  const [key, setKey] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState<TranslationKey | null>(null)
  const request = useRef<AbortController | null>(null)

  useEffect(() => {
    desktop?.key.onLink((value) => {
      request.current?.abort()
      setKey(value)
      setError(null)
      setVerifying(false)
    })
  }, [])

  if (!key) {
    return null
  }
  const close = () => {
    request.current?.abort()
    setKey(null)
  }
  const confirm = async () => {
    const controller = new AbortController()
    request.current = controller
    setVerifying(true)
    setError(null)
    try {
      await verifyAndSaveKey(key, controller.signal)
      setKey(null)
      showToast({ key: 'keySaved' })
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
      title={t('keyLinkTitle')}
      onClose={() => {
        if (!verifying) {
          close()
        }
      }}
      footer={
        <>
          <Button variant="outlined" disabled={verifying} onClick={close}>
            {t('cancel')}
          </Button>
          <Button autoFocus disabled={verifying} onClick={() => void confirm()}>
            {t(verifying ? 'apiKeyVerifying' : 'keyLinkConfirm')}
          </Button>
        </>
      }
    >
      {t(saved ? 'keyLinkReplaceDescription' : 'keyLinkDescription')}
      <div className={styles.key}>{maskKey(key)}</div>
      {error ? (
        <div className={styles.error} role="alert">
          {t(error)}
        </div>
      ) : null}
    </Modal>
  )
}
