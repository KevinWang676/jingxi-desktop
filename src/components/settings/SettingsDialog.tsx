import clsx from 'clsx'
import { useId, useRef, useState, type ReactNode } from 'react'
import {
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFolderOutline16,
  IconFollowsystemOutline16,
  IconKeyOutline16,
  IconLightOutline16,
  IconPaletteOutline16,
  IconSettingsOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import { useCharacter } from '../../services/characters/store.js'
import { JINGXI_ID } from '../../services/characters/types.js'
import { useChatStore } from '../../services/chat/store.js'
import { useMemory } from '../../services/memory/store.js'
import { Checkbox } from '../base/Checkbox.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import { desktop } from '../../services/desktop.js'
import { useBackgrounds } from '../../services/backgrounds.js'
import { BackgroundPicker } from '../background/BackgroundPicker.js'
import {
  BACKGROUND_BLUR_MAX,
  BACKGROUND_DIM_MAX,
  isChineseBrowser,
  setBackground,
  setBackgroundBlur,
  setBackgroundDim,
  setLocale,
  setLocation,
  setTextSize,
  setThemePreference,
  setUserName,
  TEXT_SIZES,
  USER_NAME_MAX,
  useSettings,
  type TextSize,
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { Slider } from '../base/Slider.js'
import { showToast } from '../base/toastState.js'
import { ModelSettings } from './ModelSettings.js'
import { VoiceSettings } from './VoiceSettings.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import { DiarySettings } from '../diary/DiarySettings.js'
import { formatCount } from '../../utils/format.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗：分「通用」（语言、位置、怎么称呼我、声音）、「密钥与服务」（鲸喜密钥、模型、联网搜索）、
 * 「外观」（主题、文字大小、聊天背景）与「数据」（导入、导出、数据位置、删除）。
 * 角色的名字与设定不在这里：它们在每个角色自己的档案里；记忆有自己的一页（边栏底部的「记忆」）。
 * 宽窗口里是居中的弹窗，左边一列导航；窄窗口里从底部升起、占满高度，导航横排在内容上方。
 * 每一项都是「左边标题和一句说明，右边控件」，项与项之间一条细线，不套框。
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  const historyImport = useHistoryImport()
  return open ? <SettingsContent historyImport={historyImport} /> : null
}

const sections: { value: SettingsSection; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'general',
    label: 'settingDialogAsideGeneralOptionLabel',
    icon: <IconSettingsOutline16 />,
  },
  { value: 'keys', label: 'settingDialogAsideKeysOptionLabel', icon: <IconKeyOutline16 /> },
  {
    value: 'appearance',
    label: 'settingDialogAsideAppearanceOptionLabel',
    icon: <IconPaletteOutline16 />,
  },
  { value: 'data', label: 'settingDialogAsideDataOptionLabel', icon: <IconDataOutline16 /> },
]

const SettingsContent = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  const baseId = useId()
  const tabsRef = useRef<HTMLDivElement>(null)
  /** 方向键在分组之间移动：选中并聚焦相邻的那一个 */
  const onTabKeyDown = (event: React.KeyboardEvent) => {
    const offset =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0
    if (offset === 0) {
      return
    }
    event.preventDefault()
    const index = sections.findIndex((item) => item.value === section)
    const next = sections[(index + offset + sections.length) % sections.length]
    if (next) {
      setSection(next.value)
      tabsRef.current?.querySelector<HTMLElement>(`[data-section="${next.value}"]`)?.focus()
    }
  }
  const current = sections.find((item) => item.value === section) ?? sections[0]
  return (
    <>
      <Modal
        title={t('settings')}
        closable
        className={styles.dialog}
        mainClassName={styles.dialogMain}
        onClose={() => {
          if (!historyDelete.busy) {
            historyImport.dismiss()
            closeSettings()
          }
        }}
      >
        <div
          ref={tabsRef}
          role="tablist"
          aria-label={t('settings')}
          className={styles.navigation}
          onKeyDown={onTabKeyDown}
        >
          {sections.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              id={`${baseId}-${item.value}`}
              data-section={item.value}
              aria-selected={section === item.value}
              aria-controls={`${baseId}-panel`}
              tabIndex={section === item.value ? 0 : -1}
              className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
              onClick={() => setSection(item.value)}
            >
              {item.icon}
              {t(item.label)}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id={`${baseId}-panel`}
          aria-labelledby={`${baseId}-${section}`}
          className={styles.content}
        >
          <h2 className={styles.heading}>{current ? t(current.label) : null}</h2>
          {section === 'general' ? (
            <>
              <div className={styles.group}>
                <LocaleSetting />
                <LocationSetting />
                <UserNameSetting />
              </div>
              <VoiceSettings />
              <div className={clsx(styles.group, styles.groupApart)}>
                <div className={styles.groupTitle}>{t('diaryTitle')}</div>
                <DiarySettings />
              </div>
            </>
          ) : section === 'keys' ? (
            <ModelSettings />
          ) : section === 'appearance' ? (
            <>
              <div className={styles.group}>
                <ThemeSetting />
                <TextSizeSetting />
              </div>
              <BackgroundSetting />
            </>
          ) : (
            <>
              {/* 先导出（备份）、再导入（换电脑时恢复），最后是数据放在哪里 */}
              <div className={styles.group}>
                <ExportHistory disabled={historyBusy} />
                <ImportHistory historyImport={historyImport} disabled={historyBusy} />
                <DataLocation />
              </div>
              {/* 删不回来的操作单独成组，和上面隔开一段 */}
              <div className={clsx(styles.group, styles.groupApart)}>
                <SettingCell
                  label={t('deleteAllSessions')}
                  description={t('deleteAllSessionsModalTitle')}
                  status={null}
                  action={
                    <Button
                      variant="dangerOutlined"
                      size="m"
                      className={styles.cellButton}
                      disabled={historyBusy}
                      onClick={historyDelete.open}
                    >
                      {t('delete')}
                    </Button>
                  }
                />
              </div>
            </>
          )}
        </div>
      </Modal>
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  const memoryCount = useMemory((state) => state.items.length)
  // 记忆目前由所有角色共用，这里以鲸喜的名字称呼它
  const { name } = useCharacter(JINGXI_ID)
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            aria-busy={historyDelete.busy}
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </>
      }
    >
      {t('deleteAllSessionsModalDescription')}
      {memoryCount > 0 ? (
        <Checkbox
          className={styles.deleteMemory}
          checked={historyDelete.forgetMemory}
          disabled={historyDelete.busy}
          onChange={historyDelete.setForgetMemory}
        >
          {t('deleteAllForgetMemory', { name, count: formatCount(memoryCount) })}
        </Checkbox>
      ) : null}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const [forgetMemory, setForgetMemory] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory({ forgetMemory })
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    forgetMemory,
    setForgetMemory,
    open: () => {
      setForgetMemory(false)
      setOpened(true)
    },
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

/** 怎么称呼我：所有「TA 来到我的世界」的角色都用这个称呼。输入即保存，对之后的消息生效。 */
const UserNameSetting = () => {
  const t = useTranslate()
  const userName = useSettings((state) => state.userName)
  return (
    <SettingCell
      label={t('settingsUserName')}
      description={t('settingsUserNameDescription')}
      status={null}
      action={
        <input
          className={clsx('jx-input', styles.textInput)}
          value={userName}
          maxLength={USER_NAME_MAX}
          placeholder={t('settingsUserNamePlaceholder')}
          aria-label={t('settingsUserName')}
          onChange={(event) => setUserName(event.target.value)}
        />
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/** 分段选择里的方向键：在选项之间移动并选中（单选组的常规操作） */
const onSegmentKeyDown = <T extends string>(
  event: React.KeyboardEvent<HTMLDivElement>,
  values: readonly T[],
  current: T,
  select: (value: T) => void
) => {
  const offset =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0
  if (offset === 0) {
    return
  }
  event.preventDefault()
  const next = values[(values.indexOf(current) + offset + values.length) % values.length]
  if (next !== undefined) {
    select(next)
    event.currentTarget.querySelector<HTMLElement>(`[data-value="${next}"]`)?.focus()
  }
}

/** 主题：浅色 / 深色 / 跟随系统，一行里的分段选择 */
const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <SettingCell
      label={label}
      status={null}
      className={styles.wrapCell}
      action={
        <div
          role="radiogroup"
          aria-label={label}
          className={clsx('jx-segment', styles.segment)}
          onKeyDown={(event) =>
            onSegmentKeyDown(
              event,
              themeOptions.map((option) => option.value),
              themePreference,
              setThemePreference
            )
          }
        >
          {themeOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              data-value={option.value}
              aria-checked={themePreference === option.value}
              tabIndex={themePreference === option.value ? 0 : -1}
              className={clsx('jx-segment-item', styles.segmentItem)}
              onClick={() => setThemePreference(option.value)}
            >
              {option.icon}
              {t(option.label)}
            </button>
          ))}
        </div>
      }
    />
  )
}

const textSizeLabels: Record<TextSize, TranslationKey> = {
  small: 'textSizeSmall',
  standard: 'textSizeStandard',
  large: 'textSizeLarge',
}

/** 文字大小：小 / 标准 / 大。对话正文和界面文字一起换一档，立即生效 */
const TextSizeSetting = () => {
  const t = useTranslate()
  const textSize = useSettings((state) => state.textSize)
  const label = t('textSize')
  return (
    <SettingCell
      label={label}
      description={t('textSizeDescription')}
      status={null}
      className={styles.wrapCell}
      action={
        <div
          role="radiogroup"
          aria-label={label}
          className={clsx('jx-segment', styles.segment)}
          onKeyDown={(event) => onSegmentKeyDown(event, TEXT_SIZES, textSize, setTextSize)}
        >
          {TEXT_SIZES.map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              data-value={value}
              aria-checked={textSize === value}
              tabIndex={textSize === value ? 0 : -1}
              className={clsx('jx-segment-item', styles.segmentItem)}
              onClick={() => setTextSize(value)}
            >
              {t(textSizeLabels[value])}
            </button>
          ))}
        </div>
      }
    />
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 选中文件后直接检查并导入：导入只新增或更新对话，不会删除已有记录，无需二次确认。 */
const useHistoryImport = () => {
  const [progress, setProgress] = useState<{ processed: number; total?: number } | null>(null)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const run = async (file: File) => {
    if (importing.current) {
      return
    }
    importing.current = true
    setProgress({ processed: 0 })
    setStatus(null)
    try {
      const { added, updated, skipped } = await importHistory(file, (processed, total) =>
        setProgress({ processed, total })
      )
      setStatus({
        key: skipped > 0 ? 'historyImportedWithSkipped' : 'historyImported',
        params: { added, updated, skipped },
      })
    } catch (error) {
      setStatus(
        error instanceof BackupError
          ? { key: 'historyImportFailedReason', reason: error.key, error: true }
          : { key: 'historyImportFailed', error: true }
      )
    } finally {
      importing.current = false
      setProgress(null)
    }
  }

  return {
    busy: progress !== null,
    progress,
    status,
    select: (file: File) => void run(file),
    dismiss: () => setStatus(null),
  }
}

/** 导入 = 合并：把选中文件里的对话并入本地记录。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const { progress } = historyImport

  return (
    <SettingCell
      className={progress ? styles.importing : undefined}
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            aria-busy={historyImport.busy}
            aria-label={historyImport.busy ? t('historyImport') : undefined}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            {progress ? <span className={styles.busyDot} aria-hidden /> : <IconUploadOutline14 />}
            {t('historyImportPick')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
          {progress?.total !== undefined && (
            <div className={styles.importProgress}>
              <div
                className={styles.importTrack}
                role="progressbar"
                aria-label={t('historyImport')}
                aria-valuemin={0}
                aria-valuemax={progress.total}
                aria-valuenow={progress.processed}
              >
                <span
                  style={{
                    width: `${progress.total ? (progress.processed / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <span className={styles.importCount}>
                {formatCount(progress.processed)} / {formatCount(progress.total)}
              </span>
            </div>
          )}
        </>
      }
    />
  )
}

/** 聊天背景：图库选择默认背景，并调节遮罩与模糊（对所有背景生效）；单个对话在侧栏的「⋯」里另选。 */
const BackgroundSetting = () => {
  const t = useTranslate()
  const background = useSettings((state) => state.background)
  const dim = useSettings((state) => state.backgroundDim)
  const blur = useSettings((state) => state.backgroundBlur)
  const hasImages = useBackgrounds((state) => state.ids.length > 0)
  const label = t('backgroundLabel')
  return (
    <div className={clsx(styles.group, styles.groupApart, styles.background)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        <div className={styles.description}>{t('backgroundDescription')}</div>
      </div>
      <div className={styles.backgroundPicker}>
        <BackgroundPicker
          label={label}
          value={background}
          onChange={(value) => setBackground(value ?? null)}
        />
      </div>
      {hasImages ? (
        <div className={styles.sliders}>
          <RangeSetting
            label={t('backgroundDim')}
            value={dim}
            max={BACKGROUND_DIM_MAX}
            format={(value) => `${value}%`}
            onChange={setBackgroundDim}
          />
          <RangeSetting
            label={t('backgroundBlur')}
            value={blur}
            max={BACKGROUND_BLUR_MAX}
            format={(value) => String(value)}
            onChange={setBackgroundBlur}
          />
        </div>
      ) : null}
    </div>
  )
}

const RangeSetting = ({
  label,
  value,
  max,
  format,
  onChange,
}: {
  label: string
  value: number
  max: number
  format: (value: number) => string
  onChange: (value: number) => void
}) => (
  <label className={styles.slider}>
    <span className={styles.sliderLabel}>{label}</span>
    <Slider
      min={0}
      max={max}
      step={1}
      value={value}
      aria-valuetext={format(value)}
      onChange={(event) => onChange(Number(event.target.value))}
    />
    <span className={styles.sliderValue}>{format(value)}</span>
  </label>
)

/** 桌面应用：说明对话保存的位置，并可在文件管理器中打开。 */
const DataLocation = () => {
  const t = useTranslate()
  if (!desktop) {
    return null
  }
  const { dataPath, revealData } = desktop
  return (
    <SettingCell
      label={t('dataLocation')}
      description={t('dataLocationDescription', { path: dataPath })}
      status={null}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          onClick={() => void revealData()}
        >
          <IconFolderOutline16 />
          {t('dataLocationOpen')}
        </Button>
      }
    />
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}
