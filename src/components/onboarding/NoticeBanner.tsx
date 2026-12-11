import { useTranslate } from '../../i18n/index.js'
import { dismissNotice, useNotice } from '../../services/keyStatus.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import clsx from 'clsx'
import { useSyncExternalStore } from 'react'
import { IconOfflineOutline16 } from '../base/shellIcons.js'
import styles from './NoticeBanner.module.css'

/**
 * 对话区顶部的通栏提示。
 * - 离线：一条细细的「离线中」。翻看对话、记忆照常，发送要等联网。
 * - 服务端的通知（如内置模型更换的预告）：一条细长的提示，可以关掉，同一条只出现一次。
 * 模型不会悄悄更换——要换，会先在这里说。
 */
export const NoticeBanner = () => {
  const t = useTranslate()
  const notice = useNotice()
  const online = useOnline()
  return (
    <>
      {online ? null : (
        <div className={clsx('jx-banner', styles.offline)} role="status">
          <IconOfflineOutline16 />
          {t('offlineBar')}
        </div>
      )}
      {notice ? <Notice notice={notice} /> : null}
    </>
  )
}

/** 系统报告的联网状态：断网时在顶部显示一条细细的「离线中」 */
const subscribeOnline = (listener: () => void) => {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine)

const Notice = ({ notice }: { notice: NonNullable<ReturnType<typeof useNotice>> }) => {
  const t = useTranslate()
  return (
    <div className={styles.banner} role="status">
      <span className={styles.text}>
        {notice.text}
        {notice.url ? (
          <>
            {' '}
            <a href={notice.url} target="_blank" rel="noreferrer">
              {t('noticeLearnMore')}
            </a>
          </>
        ) : null}
      </span>
      <IconButton
        icon={<IconCloseOutline16 />}
        aria-label={t('close')}
        onClick={() => dismissNotice(notice.id)}
      />
    </div>
  )
}
