import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { FieldChange, RefreshDiff } from '../../services/characters/builder/card.js'
import type { StepView } from '../../services/characters/builder/session.js'
import {
  acceptEdit,
  acceptRefresh,
  describeBuilderError,
  dismissUnverified,
  proposeEdit,
  proposeRefresh,
} from '../../services/characters/builder/tools.js'
import type { Character } from '../../services/characters/types.js'
import { Button } from '../base/Button.js'
import { IconSparkleOutline14 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { StepList } from './builder/StepList.js'
import { ChangeList, FIELD_LABELS } from './ChangeList.js'
import styles from './CardTools.module.css'

/** 组件卸载或弹窗关闭时中止还在进行的请求 */
const useAbortable = () => {
  const ref = useRef<AbortController | null>(null)
  useEffect(() => () => ref.current?.abort(), [])
  return {
    start: () => {
      ref.current?.abort()
      ref.current = new AbortController()
      return ref.current.signal
    },
    abort: () => ref.current?.abort(),
  }
}

/** 勾选的字段：缺省全选 */
const useSelection = () => {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  return {
    selected,
    reset: (fields: string[]) => setSelected(new Set(fields)),
    toggle: (field: string, checked: boolean) =>
      setSelected((current) => {
        const next = new Set(current)
        if (checked) {
          next.add(field)
        } else {
          next.delete(field)
        }
        return next
      }),
  }
}

/**
 * 「让 AI 帮我改」：写一句要求（「把他写得更毒舌一点」），模型提出要改的字段，
 * 逐项对比改动前后，采纳或放弃。采纳的改动之后仍可以在字段上「恢复原样」。
 */
const AiEditDialog = ({ character, onClose }: { character: Character; onClose: () => void }) => {
  const t = useTranslate()
  const request = useAbortable()
  const selection = useSelection()
  const [instruction, setInstruction] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ changes: FieldChange[]; summary: string } | null>(null)

  const propose = async () => {
    const signal = request.start()
    setPending(true)
    setError('')
    try {
      const proposal = await proposeEdit(character, instruction, signal)
      setResult(proposal)
      selection.reset(proposal.changes.map((change) => change.field))
    } catch (failure) {
      if (!signal.aborted) {
        setError(describeBuilderError(failure))
      }
    } finally {
      if (!signal.aborted) {
        setPending(false)
      }
    }
  }

  const accept = () => {
    if (!result) {
      return
    }
    acceptEdit(
      character.id,
      result.changes.filter((change) => selection.selected.has(change.field))
    )
    showToast({ key: 'builderEditApplied' })
    onClose()
  }

  return (
    <Modal
      title={t('builderEditTitle')}
      closable
      className={styles.dialog}
      mainClassName={styles.dialogMain}
      onClose={onClose}
      footer={
        result ? (
          <>
            <Button variant="quiet" onClick={() => setResult(null)}>
              {t('builderEditAgain')}
            </Button>
            <Button variant="outlined" onClick={onClose}>
              {t('builderDiscard')}
            </Button>
            <Button disabled={selection.selected.size === 0} onClick={accept}>
              {t('builderAccept')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="outlined" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button disabled={!instruction.trim() || pending} onClick={() => void propose()}>
              {t(pending ? 'builderEditPending' : 'builderEditSubmit')}
            </Button>
          </>
        )
      }
    >
      {result ? (
        result.changes.length > 0 ? (
          <>
            {result.summary ? <div className={styles.summary}>{result.summary}</div> : null}
            <ChangeList
              changes={result.changes}
              selected={selection.selected}
              onToggle={selection.toggle}
            />
          </>
        ) : (
          <div className={styles.summary}>{result.summary || t('builderEditNothing')}</div>
        )
      ) : (
        <>
          <textarea
            className={clsx('jx-textarea', styles.instruction)}
            value={instruction}
            rows={3}
            maxLength={1000}
            autoFocus
            disabled={pending}
            placeholder={t('builderEditPlaceholder')}
            aria-label={t('builderEditTitle')}
            onChange={(event) => setInstruction(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                (event.metaKey || event.ctrlKey) &&
                !event.nativeEvent.isComposing &&
                instruction.trim() &&
                !pending
              ) {
                void propose()
              }
            }}
          />
          <div className={styles.note}>{t('builderEditHint')}</div>
          {error ? (
            <div className={styles.error} role="alert">
              {error}
            </div>
          ) : null}
        </>
      )}
    </Modal>
  )
}

/**
 * 「重新查资料」：再查一遍、再写一遍，然后只把与现在不同的地方列出来。
 * 用户亲手改过的字段不在可选之列；其余每一项由用户决定换不换。
 */
const RefreshDialog = ({ character, onClose }: { character: Character; onClose: () => void }) => {
  const t = useTranslate()
  const request = useAbortable()
  const selection = useSelection()
  const [steps, setSteps] = useState<StepView[]>([])
  const [phase, setPhase] = useState<'intro' | 'working' | 'done'>('intro')
  const [error, setError] = useState('')
  const [diff, setDiff] = useState<RefreshDiff | null>(null)

  const start = async () => {
    const signal = request.start()
    setPhase('working')
    setSteps([])
    setError('')
    try {
      const { diff: found } = await proposeRefresh(character, signal, (step) => {
        const now = Date.now()
        setSteps((current) =>
          current.some((item) => item.id === step.id)
            ? current.map((item) =>
                item.id === step.id
                  ? { ...item, ...step, ...(step.state === 'active' ? {} : { endedAt: now }) }
                  : item
              )
            : [...current, { ...step, startedAt: now }]
        )
      })
      setDiff(found)
      // 开场白、示例对话这类由模型撰写的内容每次都不一样：缺省不换，免得把用户看顺眼的换掉
      selection.reset(
        found.changes.filter((change) => change.origin === 'source').map((change) => change.field)
      )
      setPhase('done')
    } catch (failure) {
      if (!signal.aborted) {
        setError(describeBuilderError(failure))
        setPhase('intro')
      }
    }
  }

  const apply = (fields: readonly string[]) => {
    if (diff) {
      acceptRefresh(character.id, diff, fields)
      showToast({ key: 'builderRefreshApplied' })
    }
    onClose()
  }

  const kept = (diff?.kept ?? [])
    .map((field) => FIELD_LABELS[field])
    .filter((label) => label !== undefined)
    .map((label) => t(label))

  return (
    <Modal
      title={t('builderRefresh')}
      closable
      className={styles.dialog}
      mainClassName={styles.dialogMain}
      onClose={onClose}
      footer={
        phase === 'done' && diff && diff.changes.length > 0 ? (
          <>
            <Button variant="outlined" onClick={onClose}>
              {t('builderDiscard')}
            </Button>
            <Button
              variant="outlined"
              onClick={() => apply(diff.changes.map((change) => change.field))}
            >
              {t('builderAcceptAll')}
            </Button>
            <Button
              disabled={selection.selected.size === 0}
              onClick={() => apply([...selection.selected])}
            >
              {t('builderAcceptSelected', { count: selection.selected.size })}
            </Button>
          </>
        ) : phase === 'done' ? (
          <Button onClick={() => apply([])}>{t('close')}</Button>
        ) : (
          <>
            <Button variant="outlined" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button disabled={phase === 'working'} onClick={() => void start()}>
              {t(phase === 'working' ? 'builderRefreshPending' : 'builderRefreshStart')}
            </Button>
          </>
        )
      }
    >
      {phase === 'intro' ? (
        <>
          <div>{t('builderRefreshIntro', { name: character.name })}</div>
          {error ? (
            <div className={styles.error} role="alert">
              {error}
            </div>
          ) : null}
        </>
      ) : phase === 'working' ? (
        <StepList steps={steps} />
      ) : diff && diff.changes.length > 0 ? (
        <>
          <div className={styles.summary}>
            {t('builderRefreshFound', { count: diff.changes.length })}
            {kept.length > 0
              ? t('builderRefreshKept', { fields: kept.join(t('builderListSeparator')) })
              : ''}
          </div>
          <ChangeList
            changes={diff.changes}
            selected={selection.selected}
            onToggle={selection.toggle}
            showOrigin
          />
        </>
      ) : (
        <div className={styles.summary}>
          {t('builderRefreshSame')}
          {kept.length > 0
            ? t('builderRefreshKept', { fields: kept.join(t('builderListSeparator')) })
            : ''}
        </div>
      )}
    </Modal>
  )
}

/**
 * 档案页顶部只有一个工具：「让 AI 帮我改」，说一句话就能改档案。
 * 没查资料就写成的档案上另有一条「未经资料核实」的提示，来自作品的角色可以在那里「重新查资料」。
 */
export const CardTools = ({ character }: { character: Character }) => {
  const t = useTranslate()
  const [dialog, setDialog] = useState<'edit' | 'refresh' | null>(null)
  const canon = character.source.type === 'canon'
  return (
    <div className={styles.tools}>
      {character.unverified ? (
        <div className={styles.banner} role="status">
          <div className={styles.bannerText}>
            <strong>{t('builderUnverified')}</strong>
            {t('builderUnverifiedDescription')}
          </div>
          <div className={styles.bannerActions}>
            {canon ? (
              <button type="button" className="jx-link" onClick={() => setDialog('refresh')}>
                {t('builderRefresh')}
              </button>
            ) : null}
            <button
              type="button"
              className="jx-link jx-link-quiet"
              onClick={() => dismissUnverified(character.id)}
            >
              {t('builderUnverifiedDismiss')}
            </button>
          </div>
        </div>
      ) : null}
      <div className={styles.buttons}>
        <Button
          variant="outlined"
          size="s"
          className={styles.tool}
          onClick={() => setDialog('edit')}
        >
          <IconSparkleOutline14 />
          {t('builderEditTitle')}
        </Button>
      </div>
      {dialog === 'edit' ? (
        <AiEditDialog character={character} onClose={() => setDialog(null)} />
      ) : dialog === 'refresh' ? (
        <RefreshDialog character={character} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  )
}
