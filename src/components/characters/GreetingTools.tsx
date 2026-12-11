import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  cycleGreeting,
  describeBuilderError,
  rewriteGreeting,
} from '../../services/characters/builder/tools.js'
import type { Character } from '../../services/characters/types.js'
import { showToast } from '../base/toastState.js'
import styles from './CardTools.module.css'

/**
 * 开场白下面的两个动作：「换一句开场白」先在已有的备选里轮换（不用等），没有备选时请模型重写；
 * 「重新写几句」总是请模型按现在的档案重写一组。新的开场白对之后的新对话生效。
 */
export const GreetingTools = ({ character }: { character: Character }) => {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const rewrite = async () => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    setPending(true)
    try {
      await rewriteGreeting(character, current.signal)
    } catch (error) {
      if (!current.signal.aborted) {
        showToast(describeBuilderError(error))
      }
    } finally {
      if (!current.signal.aborted) {
        setPending(false)
      }
    }
  }

  return (
    <div className={styles.greetingTools}>
      <button
        type="button"
        className="jx-link"
        disabled={pending}
        onClick={() => {
          if (!cycleGreeting(character)) {
            void rewrite()
          }
        }}
      >
        {t('builderGreetingNext')}
      </button>
      {character.altGreetings.length > 0 ? (
        <button type="button" className="jx-link" disabled={pending} onClick={() => void rewrite()}>
          {t('builderGreetingRewrite')}
        </button>
      ) : null}
      {pending ? <span role="status">{t('builderGreetingPending')}</span> : null}
    </div>
  )
}
