import clsx from 'clsx'
import { useEffect, useId, useRef, useState } from 'react'
import { WEBSITE_KEY_URL, WEBSITE_REGISTER_URL } from '../../../desktop/builtin.js'
import { originOf } from '../../../desktop/pinning.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { ApiError } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import {
  formatResetTime,
  modelUsageRatio,
  usageRatio,
  type KeyInfo,
} from '../../services/api/key.js'
import { listModels } from '../../services/api/openai.js'
import { desktop } from '../../services/desktop.js'
import {
  KEY_STATUS_INTERVAL,
  refreshKeyStatus,
  useKeyStatus,
  verifyAndSaveKey,
} from '../../services/keyStatus.js'
import {
  BUILTIN_ID,
  createProviderId,
  formatModelName,
  providerSecretName,
  providersAvailable,
  removeProvider,
  saveBuiltinKey,
  saveProvider,
  saveSearch,
  setActiveProvider,
  useBuiltinKeySaved,
  useProviders,
  type ProviderConfig,
  type SearchConfig,
} from '../../services/providers.js'
import { createId } from '../../utils/id.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconCheckOutline16,
  IconEditOutline16,
  IconPlusOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { RevealButton } from '../base/RevealButton.js'
import { Select } from '../base/Select.js'
import { Skeleton } from '../base/Skeleton.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
import { checkKeyFormat } from '../onboarding/keyFormat.js'
import { keyErrorMessage } from '../onboarding/Onboarding.js'
import { formatCount } from '../../utils/format.js'
import { useSettings } from '../../services/settings.js'
import { useSettingsDialog } from './settingsDialogState.js'
import styles from './ModelSettings.module.css'

const describeError = (
  error: unknown,
  t: ReturnType<typeof useTranslate>,
  unauthorized: TranslationKey = 'apiKeyInvalid'
): string => {
  const condition = classifyApiError(error)
  if (condition === 'unauthorized') {
    return t(unauthorized)
  }
  if (condition === 'network') {
    return t('providerUnreachable')
  }
  const message =
    error instanceof ApiError && error.status !== undefined
      ? `${error.status} ${error.message}`.trim()
      : error instanceof Error
        ? error.message
        : String(error)
  return t('providerTestFailed', { message: message.slice(0, 200) })
}

/** 常见服务的地址与模型，一键填入后只需补上 Key */
const PRESETS: (Pick<ProviderConfig, 'name' | 'baseUrl' | 'model' | 'reasoningModel'> & {
  vision?: boolean
})[] = [
  {
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    reasoningModel: 'deepseek-reasoner',
  },
  { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', model: '', reasoningModel: '' },
  { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', model: '', reasoningModel: '' },
  { name: 'vLLM', baseUrl: 'http://localhost:8000/v1', model: '', reasoningModel: '' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: '', reasoningModel: '' },
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: '', reasoningModel: '' },
]

type Draft = ProviderConfig & { apiKey: string }

const Field = ({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: React.ReactNode
}) => (
  <label className={styles.field}>
    <span className={clsx('jx-label', styles.fieldLabel)}>{label}</span>
    {children}
    {hint ? <span className={clsx('jx-hint', styles.fieldHint)}>{hint}</span> : null}
  </label>
)

/** 新增或编辑一个 OpenAI 兼容的模型服务 */
const ProviderEditor = ({
  initial,
  onClose,
}: {
  /** 编辑已有服务；undefined 为新增 */
  initial?: ProviderConfig
  onClose: () => void
}) => {
  const t = useTranslate()
  const listId = useId()
  const hasSavedKey = useProviders(
    (state) => initial !== undefined && state.secrets.includes(providerSecretName(initial.id))
  )
  const [draft, setDraft] = useState<Draft>(() => ({
    id: initial?.id ?? createProviderId(),
    name: initial?.name ?? '',
    baseUrl: initial?.baseUrl ?? '',
    model: initial?.model ?? '',
    reasoningModel: initial?.reasoningModel ?? '',
    vision: initial?.vision ?? false,
    apiKey: '',
  }))
  const [models, setModels] = useState<string[]>([])
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const request = useRef<AbortController | null>(null)
  const patch = (value: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...value }))
    setStatus(null)
  }
  const baseUrl = draft.baseUrl.trim()
  const urlValid = /^https?:\/\/[^\s/]+/i.test(baseUrl)
  // 已保存的 Key 只会发往保存它时的主机：地址换了主机，就需要重新填写
  const sameHost = initial !== undefined && originOf(baseUrl) === originOf(initial.baseUrl)
  const keyUsable = hasSavedKey && sameHost

  const test = async () => {
    if (!urlValid || testing) {
      return
    }
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setTesting(true)
    setStatus(null)
    try {
      const found = await listModels(
        {
          baseUrl,
          // 编辑时没有重新输入 Key，就用已保存的那一个。
          ...(draft.apiKey.trim()
            ? { apiKey: draft.apiKey.trim() }
            : initial && sameHost
              ? { keyOf: initial.id }
              : {}),
        },
        controller.signal
      )
      setModels(found)
      setStatus({ text: t('providerTestOk', { count: found.length }) })
      if (!draft.model.trim() && found.length === 1) {
        setDraft((current) => ({ ...current, model: found[0] }))
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setStatus({ text: describeError(error, t), error: true })
      }
    } finally {
      if (request.current === controller) {
        request.current = null
        setTesting(false)
      }
    }
  }

  const save = async () => {
    if (saving) {
      return
    }
    if (!urlValid) {
      setStatus({ text: t('providerUrlInvalid'), error: true })
      return
    }
    if (!draft.model.trim()) {
      setStatus({ text: t('providerModelRequired'), error: true })
      return
    }
    setSaving(true)
    try {
      const { apiKey, ...provider } = draft
      const saved = await saveProvider(
        { ...provider, name: provider.name.trim() || provider.model.trim() },
        // 没有输入新 Key 时保留已保存的
        apiKey.trim() ? apiKey : undefined
      )
      if (!saved) {
        setStatus({ text: t('providerUrlInvalid'), error: true })
        return
      }
      if (!initial) {
        setActiveProvider(saved.id)
      }
      request.current?.abort()
      onClose()
    } catch {
      setStatus({ text: t('providerSaveFailed'), error: true })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={t(initial ? 'providerEdit' : 'providerAdd')}
      closable
      className={styles.editor}
      mainClassName={styles.editorMain}
      onClose={() => {
        request.current?.abort()
        onClose()
      }}
      footer={
        <div className={styles.editorFooter}>
          <span
            className={clsx(styles.editorStatus, status?.error && styles.statusError)}
            role="status"
          >
            {status?.text}
          </span>
          <Button variant="outlined" disabled={!urlValid || testing} onClick={() => void test()}>
            {t(testing ? 'providerTesting' : 'providerTest')}
          </Button>
          <Button disabled={saving} onClick={() => void save()}>
            {t('save')}
          </Button>
        </div>
      }
    >
      {initial ? null : (
        <div className={styles.presets}>
          <span className={clsx('jx-label', styles.fieldLabel)}>{t('providerPresets')}</span>
          <div className={styles.presetList}>
            {PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                aria-pressed={draft.baseUrl === preset.baseUrl}
                className={clsx(
                  styles.preset,
                  draft.baseUrl === preset.baseUrl && styles.presetActive
                )}
                onClick={() => {
                  setModels([])
                  patch({ ...preset, vision: preset.vision ?? false })
                }}
              >
                {preset.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <Field label={t('providerBaseUrl')} hint={t('providerBaseUrlHint')}>
        <input
          className="jx-input jx-input-mono"
          value={draft.baseUrl}
          placeholder="https://api.example.com/v1"
          spellCheck={false}
          autoComplete="off"
          autoFocus={!initial}
          onChange={(event) => patch({ baseUrl: event.target.value })}
        />
      </Field>
      <Field
        label="API Key"
        hint={t(hasSavedKey && !sameHost ? 'providerKeyHostChanged' : 'providerKeyHint')}
      >
        <input
          className="jx-input"
          type="password"
          value={draft.apiKey}
          placeholder={t(keyUsable ? 'providerKeySaved' : 'providerKeyPlaceholder')}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => patch({ apiKey: event.target.value })}
        />
      </Field>
      <div className={styles.fieldRow}>
        <Field label={t('providerModel')}>
          <input
            className={clsx('jx-input jx-input-mono', styles.modelInput)}
            value={draft.model}
            list={listId}
            placeholder={t('providerModelPlaceholder')}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => patch({ model: event.target.value })}
          />
        </Field>
        <Field label={t('providerReasoningModel')}>
          <input
            className={clsx('jx-input jx-input-mono', styles.modelInput)}
            value={draft.reasoningModel}
            list={listId}
            placeholder={t('providerReasoningPlaceholder')}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => patch({ reasoningModel: event.target.value })}
          />
        </Field>
        <datalist id={listId}>
          {models.map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
      </div>
      <Field label={t('providerName')}>
        <input
          className="jx-input"
          value={draft.name}
          maxLength={60}
          placeholder={draft.model.trim() || t('providerNamePlaceholder')}
          onChange={(event) => patch({ name: event.target.value })}
        />
      </Field>
      <div className={styles.switchRow}>
        <div>
          <div className={clsx('jx-label', styles.fieldLabel)}>{t('providerVision')}</div>
          <div className="jx-hint">{t('providerVisionHint')}</div>
        </div>
        <Switch
          checked={draft.vision}
          ariaLabel={t('providerVision')}
          onChange={(vision) => patch({ vision })}
        />
      </div>
    </Modal>
  )
}

const SEARCH_LABELS: Record<SearchConfig['backend'], TranslationKey> = {
  jingxi: 'searchBackendJingxi',
  none: 'searchBackendNone',
  searxng: 'searchBackendSearxng',
  tavily: 'searchBackendTavily',
  bocha: 'searchBackendBocha',
}

/** 联网搜索：默认用鲸喜自建的搜索服务，也可以换成自己的 SearXNG 或第三方服务；保存时顺带搜一次确认可用 */
const SearchSettings = () => {
  const t = useTranslate()
  const saved = useProviders((state) => state.search)
  const hasKey = useProviders((state) => state.secrets.includes('search'))
  const hasAccessKey = useBuiltinKeySaved()
  const [backend, setBackend] = useState(saved.backend)
  const [url, setUrl] = useState(saved.url)
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const needsKey = backend === 'tavily' || backend === 'bocha'
  const dirty =
    backend !== saved.backend ||
    (backend === 'searxng' && url.trim() !== saved.url) ||
    apiKey !== ''
  const complete =
    backend === 'none' ||
    (backend === 'jingxi' && hasAccessKey) ||
    (backend === 'searxng'
      ? /^https?:\/\/[^\s/]+/i.test(url.trim())
      : apiKey.trim() !== '' || (hasKey && backend === saved.backend))

  const save = async () => {
    if (busy || !complete || !desktop) {
      return
    }
    setBusy(true)
    setStatus(null)
    try {
      // 换了服务商时旧 Key 不再适用；SearXNG 的 Key 可选，留空即清除。
      const keepKey = apiKey.trim() === '' && backend === saved.backend && backend !== 'none'
      await saveSearch(
        { backend, url: backend === 'searxng' ? url.trim() : '' },
        keepKey ? undefined : apiKey
      )
      setApiKey('')
      setUrl(useProviders.getState().search.url)
      if (backend === 'none') {
        setStatus({ text: t('searchSaved') })
        return
      }
      const result = await desktop.web.search(createId(), 'Wikipedia')
      if (result.ok) {
        setStatus({ text: t('searchTestOk', { count: result.value.length }) })
      } else {
        const key: TranslationKey =
          result.code === 'unauthorized'
            ? backend === 'searxng'
              ? 'searchSearxngForbidden'
              : backend === 'jingxi'
                ? 'searchJingxiUnauthorized'
                : 'apiKeyInvalid'
            : result.code === 'rate_limited'
              ? 'searchRateLimited'
              : result.code === 'bad_response'
                ? 'searchBadResponse'
                : result.code === 'timeout' || result.code === 'network'
                  ? 'providerUnreachable'
                  : 'searchTestFailed'
        setStatus({
          text: t(key, { message: result.status ? `HTTP ${result.status}` : result.message }),
          error: true,
        })
      }
    } catch {
      setStatus({ text: t('providerSaveFailed'), error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>{t('searchSettingsTitle')}</h3>
      <div className={styles.sectionDescription}>{t('searchSettingsDescription')}</div>
      <div className={styles.searchRow}>
        <Select
          ariaLabel={t('searchSettingsTitle')}
          className={styles.searchSelect}
          value={backend}
          options={(Object.keys(SEARCH_LABELS) as SearchConfig['backend'][]).map((value) => ({
            value,
            label: t(SEARCH_LABELS[value]),
          }))}
          onChange={(value) => {
            setBackend(value)
            setApiKey('')
            setStatus(null)
          }}
        />
        {backend === 'searxng' ? (
          <input
            className={clsx('jx-input jx-input-mono', styles.searchInput)}
            value={url}
            placeholder="http://localhost:8080"
            spellCheck={false}
            autoComplete="off"
            aria-label={t('searchSearxngUrl')}
            onChange={(event) => {
              setUrl(event.target.value)
              setStatus(null)
            }}
          />
        ) : null}
        {needsKey ? (
          <input
            className={clsx('jx-input', styles.searchInput)}
            type="password"
            value={apiKey}
            placeholder={t(
              hasKey && backend === saved.backend ? 'providerKeySaved' : 'apiKeyPlaceholder'
            )}
            spellCheck={false}
            autoComplete="off"
            aria-label="API Key"
            onChange={(event) => {
              setApiKey(event.target.value)
              setStatus(null)
            }}
          />
        ) : null}
        <Button
          variant="outlined"
          size="m"
          className={styles.searchSave}
          disabled={busy || !complete || (!dirty && backend === 'none')}
          onClick={() => void save()}
        >
          {t(busy ? 'providerTesting' : dirty ? 'searchSaveAndTest' : 'searchTest')}
        </Button>
      </div>
      {backend === 'searxng' ? (
        <div className={styles.sectionDescription}>{t('searchSearxngHint')}</div>
      ) : null}
      {backend === 'jingxi' ? (
        <div className={styles.sectionDescription}>
          {t(hasAccessKey ? 'searchJingxiHint' : 'searchJingxiNeedsKey')}
        </div>
      ) : null}
      {status ? (
        <div
          className={clsx(styles.sectionStatus, status.error && styles.statusError)}
          role="status"
        >
          {status.text}
        </div>
      ) : null}
    </section>
  )
}

/** 一项服务今天的用量：名称、已用 / 额度，下面一条细线 */
const UsageBar = ({
  label,
  used,
  limit,
  unit,
  percent,
}: {
  label: string
  used: number
  limit: number | undefined
  unit: string
  /** 按比例展示（对话同时有请求数与 token 两项额度，只写用掉的百分比） */
  percent?: number | null
}) => {
  const t = useTranslate()
  const ratio = percent === undefined ? usageRatio(used, limit) : percent
  const shown = percent === undefined || percent === null ? null : Math.round(percent * 100)
  return (
    <div className={styles.usage}>
      <div className={styles.usageHead}>
        <span className={styles.usageLabel}>{label}</span>
        <span className={styles.usageCount}>
          {shown !== null
            ? t('keyUsagePercent', { percent: shown })
            : limit === undefined || ratio === null
              ? t('keyUsageUnlimited', { used: formatCount(used), unit })
              : t('keyUsageCount', { used: formatCount(used), limit: formatCount(limit), unit })}
        </span>
      </div>
      <div
        className={styles.usageTrack}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={shown !== null ? 100 : (limit ?? 0)}
        aria-valuenow={shown ?? used}
      >
        <span
          className={clsx(ratio !== null && ratio >= 1 && styles.usageFull)}
          style={{ width: `${(ratio ?? 0) * 100}%` }}
        />
      </div>
    </div>
  )
}

const KeyUsage = ({ info }: { info: KeyInfo }) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  return (
    <>
      <div className={styles.usages}>
        <UsageBar
          label={t('keyUsageModel')}
          used={info.usage.model}
          limit={info.limits?.model}
          unit={t('keyUnitRequests')}
          percent={info.limits?.modelTokens ? modelUsageRatio(info) : undefined}
        />
        <UsageBar
          label={t('keyUsageVoice')}
          used={info.usage.voiceChars}
          limit={info.limits?.voiceChars}
          unit={t('keyUnitChars')}
        />
        <UsageBar
          label={t('keyUsageSearch')}
          used={info.usage.search}
          limit={info.limits?.search}
          unit={t('keyUnitRequests')}
        />
      </div>
      {info.limits ? (
        <div className={styles.keyHint}>
          {t('keyUsageReset', { time: formatResetTime(info.resetAt, Date.now(), zh) })}
        </div>
      ) : null}
    </>
  )
}

/**
 * 鲸喜密钥：一把密钥同时打开模型、声音与搜索。保存前先向接口查询一次确认可用，保存后只显示状态与当日用量；
 * 密钥本身只保存在主进程（系统钥匙串），界面进程拿不到。设置页开着时每五分钟刷新一次用量。
 */
const KeyCard = () => {
  const t = useTranslate()
  const saved = useBuiltinKeySaved()
  const info = useKeyStatus((state) => state.info)
  const statusError = useKeyStatus((state) => state.error)
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState<TranslationKey | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [removing, setRemoving] = useState(false)
  const request = useRef<AbortController | null>(null)
  const showInput = !saved || editing

  useEffect(() => {
    void refreshKeyStatus()
    const timer = setInterval(() => void refreshKeyStatus(true), KEY_STATUS_INTERVAL)
    return () => {
      clearInterval(timer)
      request.current?.abort()
    }
  }, [])

  const submit = async () => {
    const key = value.trim()
    if (!key || verifying) {
      return
    }
    // 明显不是密钥的，当场说清楚，不必去服务器转一圈
    const problem = checkKeyFormat(key)
    if (problem) {
      setError(problem)
      return
    }
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setVerifying(true)
    setError(null)
    try {
      await verifyAndSaveKey(key, controller.signal)
      setValue('')
      setEditing(false)
      setRevealed(false)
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

  // 移除这台电脑上的密钥（官网上的那把不受影响）；没有别的模型服务时，首次启动页会回来
  const remove = async () => {
    try {
      await saveBuiltinKey(null)
      setRemoving(false)
      await refreshKeyStatus()
      showToast({ key: 'keyRemoved' })
    } catch {
      showToast({ key: 'keyRemoveFailed', type: 'error' })
    }
  }

  // 已保存的密钥此刻的状态：失效、停用、连不上，或正常
  const status: { text: string; bad?: boolean } = !saved
    ? { text: t('keyStatusMissing'), bad: true }
    : statusError === 'unauthorized'
      ? { text: t('keyInvalid'), bad: true }
      : statusError === 'keyDisabled'
        ? { text: t('keyDisabled'), bad: true }
        : statusError === 'network'
          ? { text: t('builtinUnreachable'), bad: true }
          : info
            ? {
                text: t('keyStatusActive', {
                  services: [
                    info.services.model ? t('keyUsageModel') : '',
                    info.services.voice ? t('keyUsageVoice') : '',
                    info.services.search ? t('keyUsageSearch') : '',
                  ]
                    .filter(Boolean)
                    .join(t('listSeparator')),
                }),
              }
            : { text: t('keyStatusSaved') }

  const chip = !saved
    ? { text: t('keyChipMissing'), tone: undefined }
    : status.bad
      ? { text: t('keyChipProblem'), tone: 'jx-chip-danger' }
      : { text: t('keyChipActive'), tone: 'jx-chip-accent' }

  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>{t('keyCardTitle')}</h3>
      <div className={styles.sectionDescription}>{t('keyCardDescription')}</div>
      <div className={styles.keyCard}>
        <div className={styles.keyStatus}>
          <span className={clsx('jx-chip', chip.tone, styles.keyChip)}>{chip.text}</span>
          <span
            className={clsx(styles.keyStatusText, status.bad && saved && styles.statusError)}
            role="status"
          >
            {status.text}
          </span>
          <span className={styles.keyActions}>
            {saved && !editing ? (
              <Button
                variant="outlined"
                size="m"
                className={styles.keyButton}
                onClick={() => {
                  setEditing(true)
                  setError(null)
                }}
              >
                {t('changeApiKey')}
              </Button>
            ) : null}
            {saved && !editing ? (
              <Button
                variant="quiet"
                size="m"
                className={styles.keyButton}
                onClick={() => setRemoving(true)}
              >
                {t('keyRemove')}
              </Button>
            ) : null}
            <a
              className={clsx('jx-link', styles.keyLink)}
              href={saved ? WEBSITE_KEY_URL : WEBSITE_REGISTER_URL}
              target="_blank"
              rel="noreferrer"
            >
              {t(saved ? 'keyManageOnWebsite' : 'onboardingGetKey')}
            </a>
          </span>
        </div>
        {showInput ? (
          <div className={styles.keyRow}>
            <span className={styles.secret}>
              <input
                className={clsx('jx-input', error && 'jx-invalid')}
                type={revealed ? 'text' : 'password'}
                value={value}
                placeholder={t('onboardingKeyPlaceholder')}
                aria-label={t('keyCardTitle')}
                aria-invalid={error !== null}
                spellCheck={false}
                autoComplete="off"
                autoFocus
                onChange={(event) => {
                  setValue(event.target.value)
                  setError(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    void submit()
                  } else if (event.key === 'Escape' && saved) {
                    // 只取消更换，不关闭设置弹窗
                    event.stopPropagation()
                    event.nativeEvent.stopImmediatePropagation()
                    setEditing(false)
                    setValue('')
                  }
                }}
              />
              <RevealButton
                className={styles.reveal}
                shown={revealed}
                onToggle={() => setRevealed((shown) => !shown)}
              />
            </span>
            <Button
              size="m"
              className={styles.keyButton}
              disabled={!value.trim() || verifying}
              onClick={() => void submit()}
            >
              {t(verifying ? 'apiKeyVerifying' : 'accessKeyVerify')}
            </Button>
            {saved ? (
              <Button
                variant="quiet"
                size="m"
                className={styles.keyButton}
                onClick={() => {
                  request.current?.abort()
                  setEditing(false)
                  setValue('')
                  setError(null)
                }}
              >
                {t('cancel')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <div className={clsx(styles.keyHint, styles.statusError)} role="alert">
            {t(error)}
          </div>
        ) : null}
        {saved && info ? (
          <KeyUsage info={info} />
        ) : saved && !statusError ? (
          // 用量还没查回来：先摆出三条线的形状，不转圈
          <div className={styles.usages} aria-hidden>
            {[0, 1, 2].map((row) => (
              <div key={row} className={styles.usage}>
                <Skeleton width={row === 1 ? 64 : 48} height={12} />
                <Skeleton width="100%" height={4} radius={2} />
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {removing ? (
        <Modal
          title={t('keyRemoveTitle')}
          onClose={() => setRemoving(false)}
          footer={
            <>
              <Button variant="outlined" autoFocus onClick={() => setRemoving(false)}>
                {t('cancel')}
              </Button>
              <Button variant="danger" onClick={() => void remove()}>
                {t('keyRemove')}
              </Button>
            </>
          }
        >
          {t('keyRemoveDescription')}
        </Modal>
      ) : null}
    </section>
  )
}

/**
 * 「密钥与服务」：最上面是鲸喜密钥（状态、当日用量、更换）；然后是模型——鲸喜自己的模型，
 * 或用户添加的 OpenAI 兼容服务，单选决定新回答使用哪一个；最下面是联网搜索的设置。
 */
export const ModelSettings = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const servedModel = useProviders((state) => state.servedModel)
  const keySaved = useBuiltinKeySaved()
  const [editing, setEditing] = useState<{ provider?: ProviderConfig } | null>(null)
  const [removing, setRemoving] = useState<ProviderConfig | null>(null)
  // 从「使用其他模型服务」进来：直接打开添加的表单，不用再往下找按钮。
  // 放在副作用里，表单的弹窗在设置弹窗之后挂上，叠放次序与焦点都在它身上
  const addProvider = useSettingsDialog((state) => state.addProvider)
  useEffect(() => {
    if (addProvider && providersAvailable) {
      useSettingsDialog.setState({ addProvider: false })
      setEditing({})
    }
  }, [addProvider])

  const remove = async (provider: ProviderConfig) => {
    try {
      await removeProvider(provider.id)
      setRemoving(null)
    } catch {
      showToast({ key: 'providerSaveFailed', type: 'error' })
    }
  }

  if (!providersAvailable) {
    return (
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>{t('providersTitle')}</h3>
        <div className={styles.sectionDescription}>{t('providersDescriptionWeb')}</div>
      </section>
    )
  }

  return (
    <>
      <KeyCard />
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>{t('providersTitle')}</h3>
        <div className={styles.sectionDescription}>{t('providersDescription')}</div>
        <div
          role="radiogroup"
          aria-label={t('providersTitle')}
          className={styles.providers}
          onKeyDown={(event) => {
            const offset =
              event.key === 'ArrowDown' || event.key === 'ArrowRight'
                ? 1
                : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
                  ? -1
                  : 0
            if (offset === 0 || !(event.target as HTMLElement).matches('[role="radio"]')) {
              return
            }
            event.preventDefault()
            // 单选组的常规操作：方向键移到相邻一项并选中它
            const radios = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')
            )
            const index = radios.indexOf(event.target as HTMLElement)
            const next = radios[(index + offset + radios.length) % radios.length]
            next?.focus()
            next?.click()
          }}
        >
          <div className={clsx(styles.provider, activeId === BUILTIN_ID && styles.providerActive)}>
            <button
              type="button"
              role="radio"
              aria-checked={activeId === BUILTIN_ID}
              tabIndex={activeId === BUILTIN_ID ? 0 : -1}
              className={styles.providerSelect}
              onClick={() => setActiveProvider(BUILTIN_ID)}
            >
              <span className={styles.radio}>
                {activeId === BUILTIN_ID ? <IconCheckOutline16 /> : null}
              </span>
              <span className={styles.providerText}>
                <span className={styles.providerName}>
                  {t('providerBuiltin')}
                  <span className={clsx('jx-chip', keySaved && 'jx-chip-accent')}>
                    {t(keySaved ? 'providerConfigured' : 'providerNeedsAccessKey')}
                  </span>
                </span>
                <span className={styles.providerMeta}>
                  {t('providerBuiltinMeta', { model: formatModelName(servedModel) })}
                </span>
              </span>
            </button>
          </div>
          {providers.map((provider) => (
            <div
              key={provider.id}
              className={clsx(styles.provider, activeId === provider.id && styles.providerActive)}
            >
              <button
                type="button"
                role="radio"
                aria-checked={activeId === provider.id}
                tabIndex={activeId === provider.id ? 0 : -1}
                className={styles.providerSelect}
                onClick={() => setActiveProvider(provider.id)}
              >
                <span className={styles.radio}>
                  {activeId === provider.id ? <IconCheckOutline16 /> : null}
                </span>
                <span className={styles.providerText}>
                  <span className={styles.providerName}>{provider.name}</span>
                  <span className={styles.providerMeta}>
                    {provider.model} · {provider.baseUrl.replace(/^https?:\/\//, '')}
                  </span>
                </span>
              </button>
              <div className={styles.providerActions}>
                <IconButton
                  icon={<IconEditOutline16 />}
                  tooltip={t('providerEdit')}
                  onClick={() => setEditing({ provider })}
                />
                <IconButton
                  icon={<IconTrashOutline16 />}
                  tooltip={t('delete')}
                  onClick={() => setRemoving(provider)}
                />
              </div>
            </div>
          ))}
        </div>
        <Button
          variant="quiet"
          size="m"
          className={styles.addProvider}
          onClick={() => setEditing({})}
        >
          <IconPlusOutline16 />
          {t('providerAdd')}
        </Button>
      </section>
      <SearchSettings />
      {editing ? (
        <ProviderEditor initial={editing.provider} onClose={() => setEditing(null)} />
      ) : null}
      {removing ? (
        <Modal
          title={t('providerRemoveTitle', { name: removing.name })}
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Button variant="outlined" autoFocus onClick={() => setRemoving(null)}>
                {t('cancel')}
              </Button>
              <Button variant="danger" onClick={() => void remove(removing)}>
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('providerRemoveDescription')}
        </Modal>
      ) : null}
    </>
  )
}
