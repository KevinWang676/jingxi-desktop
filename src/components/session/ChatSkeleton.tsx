import { useTranslate } from '../../i18n/index.js'
import { Skeleton } from '../base/Skeleton.js'
import styles from './ChatSkeleton.module.css'

/**
 * 对话还在读取时的占位：几行消息的形状（角色的两段话、用户的一只气泡），不转圈。
 * 读得快的时候它一闪而过，所以先隐着，过一小会儿才淡入。
 */
export const ChatSkeleton = () => {
  const t = useTranslate()
  return (
    <div className={styles.skeleton} role="status" aria-label={t('loadingLabel')}>
      <div className={styles.column}>
        <div className={styles.author}>
          <Skeleton width={22} height={22} radius="50%" />
          <Skeleton width={56} height={12} />
        </div>
        <Skeleton width="92%" />
        <Skeleton width="64%" />
        <Skeleton className={styles.bubble} width={220} height={38} radius={16} />
        <div className={styles.author}>
          <Skeleton width={22} height={22} radius="50%" />
          <Skeleton width={56} height={12} />
        </div>
        <Skeleton width="78%" />
        <Skeleton width="86%" />
        <Skeleton width="40%" />
      </div>
    </div>
  )
}
