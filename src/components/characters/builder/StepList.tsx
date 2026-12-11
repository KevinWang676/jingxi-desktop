import { useEffect, useState } from 'react'
import { useTranslate } from '../../../i18n/index.js'
import type { StepView } from '../../../services/characters/builder/session.js'
import { IconCheckOutline16, IconCloseOutline16 } from '../../base/icons.js'
import styles from './StepList.module.css'

/** 有步骤在进行时每隔一小会儿刷新一次的当前时间，用来走秒 */
const useTicker = (running: boolean) => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) {
      return
    }
    const timer = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(timer)
  }, [running])
  return now
}

const seconds = (ms: number) => (Math.max(0, ms) / 1000).toFixed(1)

/**
 * 查资料、写档案时的进度：一步一行，做完的打勾并留下用时，正在做的走秒。
 * 等待是体验的一部分——让人看到的是一件件正在做的事，而不是一个转圈。
 */
export const StepList = ({ steps }: { steps: StepView[] }) => {
  const t = useTranslate()
  const now = useTicker(steps.some((step) => step.state === 'active'))
  return (
    <ol className={styles.steps} aria-live="polite">
      {steps.map((step) => (
        <li key={step.id} className={styles.step} data-state={step.state}>
          <span className={styles.icon} aria-hidden>
            {step.state === 'active' ? (
              <span className={styles.pulse} />
            ) : step.state === 'done' ? (
              <IconCheckOutline16 />
            ) : (
              <IconCloseOutline16 />
            )}
          </span>
          <span className={styles.text}>
            {/* 做完的步骤去掉句末的省略号：「正在读萌娘百科…」变成一条记录 */}
            {step.state === 'active' ? step.text : step.text.replace(/[….]+$/, '')}
            {step.state === 'failed' ? (
              <span className={styles.failed}>{t('builderStepFailed')}</span>
            ) : null}
          </span>
          <span className={styles.time}>
            {t('builderSeconds', {
              seconds: seconds((step.endedAt ?? Math.max(now, step.startedAt)) - step.startedAt),
            })}
          </span>
        </li>
      ))}
    </ol>
  )
}
