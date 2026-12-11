import { useEffect, useRef } from 'react'
import { usePanelOverlay } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { keepTabInside } from '../base/focusTrap.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { closeSearchPanel, useSearchPanel } from './searchPanelState.js'
import { SourceCard } from './SourceCard.js'
import styles from './SearchPanel.module.css'

/**
 * 右侧「搜索结果」面板。窗口窄（1100px 以下）时和角色档案一样改为盖在页面上的抽屉：
 * 后面垫一层遮罩，点一下或按 Esc 收起；焦点进入面板，收起后回到打开它的引用角标。
 */
export const SearchPanel = () => {
  const t = useTranslate()
  const entry = useSearchPanel((state) => state.entry)
  const sources = useSearchPanel((state) => state.sources)
  const overlay = usePanelOverlay()
  const panelRef = useRef<HTMLElement>(null)
  const open = entry !== null

  useEffect(() => {
    const panel = panelRef.current
    if (!open || !overlay || !panel) {
      return
    }
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!panel.contains(document.activeElement)) {
      panel.focus({ preventScroll: true })
    }
    return () => {
      const active = document.activeElement
      if (opener?.isConnected && (!active || active === document.body || panel.contains(active))) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [open, overlay])

  if (!entry) {
    return null
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.target as Node)) {
      return
    }
    if (overlay) {
      keepTabInside(event, event.currentTarget)
    }
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
      // 收起时标记为已处理：同一下 Esc 不再去停朗读或正在生成的回答
      event.preventDefault()
      closeSearchPanel()
    }
  }

  return (
    <>
      <div className={styles.scrim} aria-hidden onClick={closeSearchPanel} />
      <aside
        ref={panelRef}
        className={styles.panel}
        role={overlay ? 'dialog' : undefined}
        aria-modal={overlay || undefined}
        aria-label={t('searchResult')}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className={styles.header}>
          <div role="heading" className={styles.title}>
            {t('searchResult')}
          </div>
          <IconButton
            icon={<IconCloseOutline16 />}
            aria-label={t('close')}
            onClick={closeSearchPanel}
          />
        </div>
        <div className={styles.content}>
          {sources.map((source) => (
            <SourceCard key={source.url} source={source} className={styles.item} />
          ))}
        </div>
      </aside>
    </>
  )
}
