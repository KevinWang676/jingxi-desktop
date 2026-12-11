import clsx from 'clsx'
import { useEffect, useId, useRef, useState } from 'react'
import { WEBSITE_REGISTER_URL } from '../../../desktop/builtin.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { classifyApiError } from '../../services/api/errors.js'
import { desktop } from '../../services/desktop.js'
import { verifyAndSaveKey } from '../../services/keyStatus.js'
import { AppLogo } from '../base/AppLogo.js'
import { Button } from '../base/Button.js'
import { RevealButton } from '../base/RevealButton.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { checkKeyFormat } from './keyFormat.js'
import styles from './Onboarding.module.css'

/** 验证失败的原因对应的提示 */
export const keyErrorMessage = (error: unknown): TranslationKey => {
  switch (classifyApiError(error)) {
    case 'unauthorized':
      return 'keyInvalid'
    case 'keyDisabled':
      return 'keyDisabled'
    case 'network':
      return 'builtinUnreachable'
    case 'rateLimited':
    case 'serverBusy':
      return 'keyServiceBusy'
    default:
      return 'keyVerifyFailed'
  }
}

/**
 * 首次启动：还没有任何可用的模型服务时，整个窗口只有这一页——鲸鱼、一句问候、一个粘贴密钥的输入框。
 * 没有账号，也没有登录：粘贴一把密钥，模型、声音与搜索就都能用了。
 * 剪贴板里恰好有一把鲸喜密钥时（多半是刚从官网复制的），一下就能用上。
 */
export const Onboarding = () => {
  const t = useTranslate()
  const [value, setValue] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState<TranslationKey | null>(null)
  const [clipboardKey, setClipboardKey] = useState<string | null>(null)
  const [revealed, setRevealed] = useState(false)
  const request = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const statusId = useId()

  // 这一页出现、以及窗口回到前台时，问主进程剪贴板里是不是一把密钥（只有格式吻合才会得到它）
  useEffect(() => {
    let active = true
    const check = () =>
      void desktop?.key.fromClipboard().then(
        (key) => active && setClipboardKey(key),
        () => undefined
      )
    check()
    window.addEventListener('focus', check)
    return () => {
      active = false
      window.removeEventListener('focus', check)
      request.current?.abort()
    }
  }, [])

  const submit = async (key: string) => {
    const candidate = key.trim()
    if (!candidate || verifying) {
      return
    }
    // 明显不是密钥的（网址、一句话、太短）当场说清楚，不必等服务器回一句「密钥无效」
    const problem = checkKeyFormat(candidate)
    if (problem) {
      setError(problem)
      inputRef.current?.focus()
      return
    }
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setVerifying(true)
    setError(null)
    try {
      // 通过后密钥已保存，这一页随之消失
      await verifyAndSaveKey(candidate, controller.signal)
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(keyErrorMessage(failure))
        inputRef.current?.focus()
      }
    } finally {
      if (request.current === controller) {
        request.current = null
        setVerifying(false)
      }
    }
  }

  const paste = async () => {
    const text = await desktop?.key.paste().catch(() => null)
    if (text) {
      setValue(text)
      setError(null)
    } else {
      setError('keyPasteEmpty')
    }
    inputRef.current?.focus()
  }

  return (
    <div className={styles.page} role="dialog" aria-modal="true" aria-label={t('onboardingTitle')}>
      <div className={styles.drag} />
      <div className={styles.card}>
        <AppLogo size={84} className={styles.logo} />
        <h1 className={styles.title}>{t('onboardingTitle')}</h1>
        <p className={styles.subtitle}>{t('onboardingSubtitle')}</p>
        <div className={styles.form}>
          <div className={clsx(styles.field, error !== null && styles.invalid)}>
            <input
              ref={inputRef}
              className={styles.input}
              type={revealed ? 'text' : 'password'}
              value={value}
              placeholder={t('onboardingKeyPlaceholder')}
              aria-label={t('onboardingKeyPlaceholder')}
              aria-invalid={error !== null}
              aria-describedby={statusId}
              spellCheck={false}
              autoComplete="off"
              autoFocus
              disabled={verifying}
              onChange={(event) => {
                setValue(event.target.value)
                setError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  void submit(value)
                }
              }}
            />
            <RevealButton
              shown={revealed}
              disabled={verifying}
              onToggle={() => setRevealed((shown) => !shown)}
            />
            <button
              type="button"
              className={styles.paste}
              disabled={verifying}
              onClick={() => void paste()}
            >
              {t('paste')}
            </button>
          </div>
          {/* 输入框下面一行始终占着位置：出错的原因，或者「使用剪贴板里的密钥」。它们出现时，下面的按钮不会跳 */}
          <div className={styles.status}>
            <div id={statusId} className={styles.error} role="alert">
              {error ? t(error) : null}
            </div>
            {clipboardKey && clipboardKey !== value.trim() && !error ? (
              <button
                type="button"
                className={styles.clipboard}
                disabled={verifying}
                onClick={() => {
                  setValue(clipboardKey)
                  void submit(clipboardKey)
                }}
              >
                {t('onboardingUseClipboard')}
              </button>
            ) : null}
          </div>
          <Button
            size="l"
            block
            className={styles.start}
            disabled={!value.trim() || verifying}
            onClick={() => void submit(value)}
          >
            {verifying ? (
              <>
                {t('onboardingVerifying')}
                <span className={styles.dots} aria-hidden>
                  <span />
                  <span />
                  <span />
                </span>
              </>
            ) : (
              t('onboardingStart')
            )}
          </Button>
        </div>
        <div className={styles.links}>
          <a href={WEBSITE_REGISTER_URL} target="_blank" rel="noreferrer">
            {t('onboardingGetKey')}
          </a>
          <span className={styles.linkDot} aria-hidden />
          <button type="button" onClick={() => openSettings('keys', { addProvider: true })}>
            {t('onboardingOtherProvider')}
          </button>
        </div>
      </div>
      <div className={styles.brand}>
        {t('appName')} · {t('appTagline')}
      </div>
    </div>
  )
}
