import clsx from 'clsx'
import { useId, useMemo, useState, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useCharacters } from '../../services/characters/store.js'
import {
  addMemory,
  clearMemory,
  dismissMemoryBackup,
  exportMemory,
  MAX_ITEM_CHARS,
  restoreArchived,
  restoreMemoryBackup,
  SHARED,
  tidyMemory,
  useMemory,
} from '../../services/memory/store.js'
import {
  setMemoryAuto,
  setMemoryEnabled,
  setMemoryShare,
  useSettings,
} from '../../services/settings.js'
import { formatDate, formatDay } from '../../utils/format.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconChevronDownOutline14,
  IconCloseOutline16,
  IconDownloadOutline16,
  IconEllipsisOutline16,
  IconRefreshOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { Menu } from '../base/Menu.js'
import { Modal } from '../base/Modal.js'
import { Skeleton } from '../base/Skeleton.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
import { saveTextFile } from '../characters/exportFile.js'
import { memoryDisplayText } from '../../services/memory/display.js'
import { MemoryItemRow } from './MemoryItemRow.js'
import { closeMemoryPage, setMemoryTab, useMemoryPage } from './memoryPageState.js'
import styles from './MemoryPage.module.css'

/** 一页的记忆多到这么多条时，才显示搜索框 */
const SEARCH_FROM = 8

/**
 * 「记忆」页：角色们记得的关于用户的一切，都摆在这里。
 * 像一页纸：按范围分页——「关于你」和每个有记忆的角色各一页。每一页里待确认的条目排在最前，然后是其余条目。
 * 页面上只有要紧的：读、改、删，和一行「手动添加」（记到正在看的这一页）。
 * 整理、导出、清空不常用，收在分页右边的「⋯」里；记忆多起来之后才出现搜索框。
 * 三个开关（记忆、自动记忆、角色之间共享「关于你」）收在标题旁的「记忆方式」里；记忆关着时自动展开。
 */
export const MemoryPage: (props: {
  /** 标题已移进页面正文，不再需要给边栏收起时的浮动按钮让位；保留这个参数只为不改调用方 */
  siderCollapsed?: boolean
}) => ReactNode = () => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const enabled = useSettings((state) => state.memoryEnabled)
  const auto = useSettings((state) => state.memoryAuto)
  const share = useSettings((state) => state.memoryShare)
  const ready = useMemory((state) => state.ready)
  const items = useMemory((state) => state.items)
  const backup = useMemory((state) => state.backup)
  const archive = useMemory((state) => state.archive)
  const tidying = useMemory((state) => state.tidying)
  const saveFailed = useMemory((state) => state.saveFailed)
  const characters = useCharacters((state) => state.characters)
  const tab = useMemoryPage((state) => state.tab)
  const [query, setQuery] = useState('')
  const [text, setText] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const [showArchive, setShowArchive] = useState(false)
  // 三个开关平时收着，让记忆本身排在最前；记忆关着的时候直接展开，开关就在眼前
  const [showOptions, setShowOptions] = useState<boolean | null>(null)
  const optionsOpen = showOptions ?? !enabled
  const optionsId = useId()

  const nameOf = (scope: string) =>
    scope === SHARED
      ? t('memoryTabShared')
      : (characters.find((character) => character.id === scope)?.name ?? t('memoryScopeDeleted'))

  // 「关于你」总在；角色按角色栏的顺序，只列有记忆的；正在看的那一页清空后也先留着
  const tabs = useMemo(() => {
    const used = new Set(items.map((item) => item.scope))
    const known = characters.map((character) => character.id)
    const orphans = [...used].filter((scope) => scope !== SHARED && !known.includes(scope))
    return [SHARED, ...known.filter((scope) => used.has(scope) || scope === tab), ...orphans]
  }, [items, characters, tab])
  const scope = tabs.includes(tab) ? tab : SHARED

  const scoped = useMemo(
    // 最近更新的排在最前
    () => items.filter((item) => item.scope === scope).sort((a, b) => b.updatedAt - a.updatedAt),
    [items, scope]
  )
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? scoped.filter((item) =>
        [item.text, memoryDisplayText(item.text)].some((text) =>
          text.toLowerCase().includes(needle)
        )
      )
    : scoped
  const unsure = shown.filter((item) => item.status === 'unsure')
  const rest = shown.filter((item) => item.status !== 'unsure')
  // 这一页整理时移走的条目，最近移走的在前
  const archived = useMemo(
    () => archive.filter((entry) => entry.item.scope === scope).reverse(),
    [archive, scope]
  )
  const searchable = scoped.length >= SEARCH_FROM || needle !== ''

  // 手动添加的一条记到正在看的这一页：「关于你」所有角色都知道，角色的那一页只有 TA 知道
  const add = () => {
    if (!text.trim()) {
      return
    }
    const error = addMemory(text, scope)
    if (error) {
      showToast({ key: error, type: 'error' })
    } else {
      setText('')
    }
  }

  const tidy = async () => {
    const outcome = await tidyMemory({ force: true })
    showToast(
      outcome === 'tidied'
        ? { key: 'memoryTidied' }
        : outcome === 'failed'
          ? { key: 'memoryTidyFailed', type: 'error' }
          : { key: 'memoryTidyNothing' }
    )
  }

  const download = () => {
    saveTextFile(
      `jingxi-memory-${formatDate(Date.now()) ?? ''}.md`,
      exportMemory(),
      'text/markdown'
    )
  }

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <IconButton
          size="m"
          tone="primary"
          icon={<IconCloseOutline16 />}
          tooltip={t('close')}
          tooltipPlacement="bottom"
          onClick={closeMemoryPage}
        />
      </div>
      <div className={styles.scroll}>
        <div className={styles.inner}>
          <div className={styles.titleRow}>
            <h1 className={styles.heading}>{t('memoryTitle')}</h1>
            <button
              type="button"
              className={clsx(styles.optionsToggle, optionsOpen && styles.optionsToggleOpen)}
              aria-expanded={optionsOpen}
              aria-controls={optionsId}
              onClick={() => setShowOptions(!optionsOpen)}
            >
              <IconSettingsOutline16 />
              {t('memoryOptions')}
              <IconChevronDownOutline14 />
            </button>
          </div>
          <p className={styles.intro}>{t('memoryPageDescription')}</p>
          {optionsOpen ? (
            <div id={optionsId} className={styles.switches}>
              <div className={styles.switchRow}>
                <div className={styles.switchText}>
                  <div className={styles.switchTitle}>{t('memoryTitle')}</div>
                  <div className={styles.description}>{t('memoryDescription')}</div>
                </div>
                <Switch
                  checked={enabled}
                  ariaLabel={t('memoryTitle')}
                  onChange={setMemoryEnabled}
                />
              </div>
              {enabled ? (
                <>
                  <div className={styles.switchRow}>
                    <div className={styles.switchText}>
                      <div className={styles.switchTitle}>{t('memoryAuto')}</div>
                      <div className={styles.description}>{t('memoryAutoDescription')}</div>
                    </div>
                    <Switch checked={auto} ariaLabel={t('memoryAuto')} onChange={setMemoryAuto} />
                  </div>
                  <div className={styles.switchRow}>
                    <div className={styles.switchText}>
                      <div className={styles.switchTitle}>{t('memoryShare')}</div>
                      <div className={styles.description}>{t('memoryShareDescription')}</div>
                    </div>
                    <Switch
                      checked={share}
                      ariaLabel={t('memoryShare')}
                      onChange={setMemoryShare}
                    />
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
          {enabled ? null : (
            <div className={clsx('jx-banner', styles.banner)} role="status">
              <span>{t('memoryOffBanner')}</span>
              <button type="button" className="jx-link" onClick={() => setMemoryEnabled(true)}>
                {t('memoryTurnOn')}
              </button>
            </div>
          )}
          {backup ? (
            <div className={clsx('jx-banner', styles.banner)} role="status">
              <span>
                {t('memoryTidiedBanner', {
                  date: formatDay(backup.at, zh) ?? '',
                  before: backup.items.length,
                })}
              </span>
              <button type="button" className="jx-link" onClick={restoreMemoryBackup}>
                {t('memoryTidyUndo')}
              </button>
              <button type="button" className="jx-link jx-link-quiet" onClick={dismissMemoryBackup}>
                {t('memoryTidyKeep')}
              </button>
            </div>
          ) : null}
          {saveFailed ? (
            <div className={clsx('jx-banner', 'jx-banner-danger', styles.banner)} role="alert">
              {t('memorySaveFailed')}
            </div>
          ) : null}
          <div className={styles.sheet}>
            <div className={styles.tabRow}>
              <div
                role="tablist"
                aria-label={t('memoryTitle')}
                className={clsx('jx-tabs', styles.tabs)}
                onKeyDown={(event) => {
                  // 方向键在各页之间移动：选中并聚焦相邻的一页
                  const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
                  const next = tabs[(tabs.indexOf(scope) + offset + tabs.length) % tabs.length]
                  if (offset === 0 || next === undefined) {
                    return
                  }
                  event.preventDefault()
                  setMemoryTab(next)
                  const buttons = event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')
                  buttons[tabs.indexOf(next)]?.focus()
                }}
              >
                {tabs.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={scope === value}
                    tabIndex={scope === value ? 0 : -1}
                    className={clsx('jx-tab', styles.tab)}
                    onClick={() => setMemoryTab(value)}
                  >
                    <span className={styles.tabName}>{nameOf(value)}</span>
                    <span className={styles.tabCount}>
                      {items.filter((item) => item.scope === value).length}
                    </span>
                  </button>
                ))}
              </div>
              <div className={styles.tools}>
                {tidying ? (
                  <span className={styles.working} role="status">
                    <span className={styles.workingDot} aria-hidden />
                    {t('memoryTidying')}
                  </span>
                ) : null}
                <Menu
                  options={[
                    ...(enabled && items.length > 0 && !tidying
                      ? [
                          {
                            key: 'tidy',
                            label: t('memoryTidy'),
                            icon: <IconRefreshOutline16 />,
                            onSelect: () => void tidy(),
                          },
                        ]
                      : []),
                    {
                      key: 'export',
                      label: t('memoryExport'),
                      icon: <IconDownloadOutline16 />,
                      onSelect: download,
                    },
                    ...(scoped.length > 0
                      ? [
                          {
                            key: 'clear',
                            label: t('memoryClear'),
                            icon: <IconTrashOutline16 />,
                            danger: true,
                            onSelect: () => setConfirmClear(true),
                          },
                        ]
                      : []),
                  ]}
                >
                  {({ open, toggle }) => (
                    <IconButton
                      icon={<IconEllipsisOutline16 />}
                      aria-label={t('more')}
                      aria-haspopup="menu"
                      aria-expanded={open}
                      onClick={toggle}
                    />
                  )}
                </Menu>
              </div>
            </div>
            <div className={styles.scopeHint}>
              {scope === SHARED
                ? t(share ? 'memoryScopeSharedHint' : 'memoryScopeSharedOffHint')
                : t('memoryScopeOnlyHint', { name: nameOf(scope) })}
            </div>
            {searchable ? (
              <label className={styles.search}>
                <IconSearchOutline16 />
                <input
                  className="jx-input"
                  type="search"
                  value={query}
                  placeholder={t('memorySearchPlaceholder')}
                  aria-label={t('memorySearchPlaceholder')}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            ) : null}
            <div className={styles.addRow}>
              <input
                className={clsx('jx-input', styles.addInput)}
                value={text}
                maxLength={MAX_ITEM_CHARS}
                disabled={!ready}
                placeholder={t('memoryAddPlaceholder')}
                aria-label={t('memoryAddPlaceholder')}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    add()
                  }
                }}
              />
              <Button variant="outlined" size="m" disabled={!text.trim() || !ready} onClick={add}>
                {t('memoryAdd')}
              </Button>
            </div>
            {!ready ? (
              <div className={styles.loading} role="status" aria-label={t('memoryLoading')}>
                {[72, 54, 86, 40].map((width) => (
                  <div key={width} className={styles.loadingRow}>
                    <Skeleton width={`${width}%`} height={16} />
                    <Skeleton width={180} height={10} />
                  </div>
                ))}
              </div>
            ) : (
              <>
                {unsure.length > 0 ? (
                  <section className={styles.group} aria-label={t('memoryUnsure')}>
                    <div className={styles.groupTitle}>
                      <span className={styles.groupDot} aria-hidden />
                      {t('memoryUnsureTitle', { count: unsure.length })}
                    </div>
                    <div className={styles.description}>{t('memoryUnsureDescription')}</div>
                    <ul className={styles.list}>
                      {unsure.map((item) => (
                        <MemoryItemRow key={item.id} item={item} />
                      ))}
                    </ul>
                  </section>
                ) : null}
                {rest.length > 0 ? (
                  <ul className={styles.list}>
                    {rest.map((item) => (
                      <MemoryItemRow key={item.id} item={item} />
                    ))}
                  </ul>
                ) : unsure.length === 0 ? (
                  <div className={styles.empty}>
                    {needle
                      ? t('memorySearchEmpty')
                      : scope === SHARED
                        ? t('memoryEmptyDescription')
                        : t('memoryEmptyCharacter', { name: nameOf(scope) })}
                  </div>
                ) : null}
                {/* 整理时移走的：收在最下面，整理出了错可以一条条放回去 */}
                {archived.length > 0 ? (
                  <section className={styles.archive}>
                    <button
                      type="button"
                      className={clsx(
                        styles.optionsToggle,
                        showArchive && styles.optionsToggleOpen
                      )}
                      aria-expanded={showArchive}
                      onClick={() => setShowArchive((value) => !value)}
                    >
                      {t('memoryArchiveTitle', { count: archived.length })}
                      <IconChevronDownOutline14 />
                    </button>
                    {showArchive ? (
                      <>
                        <div className={styles.description}>{t('memoryArchiveDescription')}</div>
                        <ul className={styles.archiveList}>
                          {archived.map((entry) => (
                            <li key={`${entry.item.id}-${entry.at}`} className={styles.archiveItem}>
                              <div className={styles.archiveMain}>
                                <div className={styles.archiveText}>
                                  {memoryDisplayText(entry.item.text)}
                                </div>
                                <div className={styles.description}>
                                  {t(
                                    entry.reason === 'cap'
                                      ? 'memoryArchivedCap'
                                      : 'memoryArchivedTidy',
                                    { date: formatDay(entry.at, zh) ?? '' }
                                  )}
                                  {entry.why ? ` · ${entry.why}` : ''}
                                </div>
                              </div>
                              <Button
                                variant="quiet"
                                size="s"
                                onClick={() => {
                                  const error = restoreArchived(entry.item.id)
                                  showToast(
                                    error
                                      ? { key: error, type: 'error' }
                                      : { key: 'memoryArchiveRestored' }
                                  )
                                }}
                              >
                                {t('memoryArchiveRestore')}
                              </Button>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </section>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
      {confirmClear ? (
        <Modal
          title={t('memoryClearScopeTitle', { scope: nameOf(scope) })}
          onClose={() => setConfirmClear(false)}
          footer={
            <>
              <Button variant="outlined" autoFocus onClick={() => setConfirmClear(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  clearMemory(scope)
                  setConfirmClear(false)
                }}
              >
                {t('memoryClear')}
              </Button>
            </>
          }
        >
          {t(scope === SHARED ? 'memoryClearSharedDescription' : 'memoryClearScopeDescription', {
            name: nameOf(scope),
            count: scoped.length,
          })}
        </Modal>
      ) : null}
    </div>
  )
}
