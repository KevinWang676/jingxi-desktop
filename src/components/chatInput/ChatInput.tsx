import clsx from 'clsx'
import { memo, useCallback, useLayoutEffect, useRef } from 'react'
import {
  IconGlobeLanguageOutline14,
  IconPaperclipOutline16,
  IconSendOutline16,
  IconStopFill16,
  IconThinkOutline14,
} from '../base/icons.js'
import type { Character } from '../../services/characters/types.js'
import { setSearch, setThinking, useSettings } from '../../services/settings.js'
import { useIsMobile } from '../../app/viewport.js'
import { sendMessage, stopReply, useChatStore } from '../../services/chat/store.js'
import {
  addDraftFiles,
  draftKeyOf,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { Tooltip } from '../base/Tooltip.js'
import { IconButton } from '../base/IconButton.js'
import { ensureProvider, useSettingsDialog } from '../settings/settingsDialogState.js'
import { getActiveProvider, isBuiltin, useActiveProvider } from '../../services/providers.js'
import { ModelPicker } from './ModelPicker.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { DraftAttachments } from './DraftAttachments.js'
import { shouldEditLast } from '../../services/chat/editLast.js'
import { requestEditLast } from '../messages/editRequestState.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

/**
 * 输入框：自适应高度的文本框 + 文件 + 模型服务、深度思考与智能搜索开关 + 发送 / 停止。
 * character 是对话的角色：「我走进 TA 的世界」里没有现实的联网，联网开关不显示
 * （原作查证是角色档案里的开关）。
 */
export const ChatInput = memo(function ChatInput({
  sessionId,
  character,
}: {
  sessionId: string | null
  character: Character
}) {
  // 切换目标时释放 DOM 状态；文字与附件由草稿服务保留。
  return (
    <Input
      key={sessionId === null ? `new:${character.id}` : `session:${sessionId}`}
      sessionId={sessionId}
      character={character}
    />
  )
})

const Input = ({ sessionId, character }: { sessionId: string | null; character: Character }) => {
  const t = useTranslate()
  const story = character.mode === 'story'
  // 新对话的草稿按角色各存一份
  const draftKey = draftKeyOf(sessionId, character.id)
  const draft = useDrafts((state) => state.drafts.get(draftKey) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(draftKey, value)
  const draftReady = prepareDraftMessage(draft) !== null
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const thinking = useSettings((state) => state.thinking)
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  const search = useSettings((state) => state.search)
  const provider = useActiveProvider()
  // 鲸喜服务随时可以思考；自定义服务只有配置了单独的思考模型时，「深度思考」开关才有意义。
  const canThink = isBuiltin(provider) || provider.reasoningModel !== ''
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const toggles = togglesRef.current
    if (!toggles) {
      return
    }

    const updateLabels = () => {
      toggles.classList.remove(styles.collapsedToggles)
      toggles.classList.toggle(styles.collapsedToggles, toggles.scrollWidth > toggles.clientWidth)
    }

    updateLabels()
    const observer = new ResizeObserver(updateLabels)
    observer.observe(toggles)
    return () => observer.disconnect()
  }, [t, provider.name, canThink, story])

  /** 附件在本机校验：图片需要当前模型支持看图，其余须是文本类文件 */
  const acceptFiles = (files: File[]) => {
    if (files.length === 0 || useChatStore.getState().importingHistory || !ensureProvider()) {
      return
    }
    void addDraftFiles(draftKey, files, getActiveProvider().vision).then((error) => {
      if (error) {
        showToast({ ...error, type: 'error' })
      }
    })
  }
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(draftKey, id)
      }
    },
    [draftKey]
  )
  const dragging = useFileDrop(acceptFiles)

  const canSend = !importingHistory && !streaming && draftReady

  const send = () => {
    if (useChatStore.getState().importingHistory || !prepareDraftMessage(getDraft(draftKey))) {
      return
    }
    // 文本与附件由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (!ensureProvider() || !sendMessage(sessionId)) {
      return
    }
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  return (
    <div
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      <DraftAttachments items={attachments} onRemove={removeFile} />
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          className={styles.textarea}
          data-chat-input
          placeholder={t('chatInputPlaceholderTo', { name: character.name })}
          rows={2}
          // 设置弹窗开着时（如首次启动填写访问密钥）不把焦点抢回输入框
          autoFocus={!isMobile && !useSettingsDialog.getState().open}
          disabled={importingHistory}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onMouseDown={(event) => {
            // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            } else if (
              sessionId !== null &&
              shouldEditLast({
                key: event.key,
                modified: event.shiftKey || event.altKey || event.metaKey || event.ctrlKey,
                composing: event.nativeEvent.isComposing,
                text,
                attachments: attachments.length,
                streaming,
              }) &&
              requestEditLast(sessionId)
            ) {
              // 空输入框里按 ↑：编辑上一条自己说的话
              event.preventDefault()
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              event.preventDefault()
              acceptFiles(files)
            }
          }}
        />
        <div className={styles.mirror} aria-hidden>
          {`${text}\n`}
        </div>
      </div>
      <div className={styles.functionRow}>
        {/* 附件 / 模型服务 / 深度思考 / 智能搜索，tooltip 在按钮上方；发送在最右 */}
        <div ref={togglesRef} className={styles.toggles}>
          <IconButton
            size="m"
            tone="tertiary"
            icon={<IconPaperclipOutline16 />}
            tooltip={t(provider.vision ? 'uploadFile' : 'uploadTextFile')}
            disabled={importingHistory}
            onClick={() => ensureProvider() && fileInputRef.current?.click()}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              acceptFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          <ModelPicker />
          {story ? null : (
            <Tooltip content={t('deactivatedSearchTooltip')}>
              <button
                type="button"
                className={clsx(styles.toggle, search && styles.selected)}
                aria-label={t('search')}
                aria-pressed={search}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setSearch(!search)}
              >
                <IconGlobeLanguageOutline14 />
                <span className={styles.toggleLabel}>{t('search')}</span>
              </button>
            </Tooltip>
          )}
          {canThink ? (
            <Tooltip content={t('deactivatedThinkTooltip')}>
              <button
                type="button"
                className={clsx(styles.toggle, thinking && styles.selected)}
                aria-label={t('thinkingSwitch')}
                aria-pressed={thinking}
                // 点击开关不抢走输入框的焦点，切换后可以直接继续打字或按回车发送。
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setThinking(!thinking)}
              >
                <IconThinkOutline14 />
                <span className={styles.toggleLabel}>{t('thinkingSwitch')}</span>
              </button>
            </Tooltip>
          ) : null}
        </div>
        <div className={styles.right}>
          {streaming && sessionId ? (
            <button
              type="button"
              className={styles.sendButton}
              aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => stopReply(sessionId)}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              aria-disabled={!canSend}
              onClick={send}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
      {dragging ? <DragMask /> : null}
    </div>
  )
}
