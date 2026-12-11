import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo } from 'react'
import { WEBSITE_KEY_URL } from '../../../desktop/builtin.js'
import { IconWarningOutline16 } from '../base/icons.js'
import { IconContinueOutline16 } from '../base/shellIcons.js'
import type { Character } from '../../services/characters/types.js'
import { describeReply } from '../../services/chat/describe.js'
import { canContinueReply, displayAnswer } from '../../services/chat/reply.js'
import { continueReply, regenerateReply } from '../../services/chat/store.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { Button } from '../base/Button.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import {
  closeSearchOnEscape,
  toggleSearchPanel,
  useSearchPanel,
} from '../search/searchPanelState.js'
import { MemoryNote } from './MemoryNote.js'
import { MessageActions } from './MessageActions.js'
import { MessageAuthor } from './MessageAuthor.js'
import { ReplyArea } from './ReplyArea.js'
import { useSpeechStatus } from '../../services/voice/player.js'
import { SpeakButton } from '../voice/SpeakButton.js'
import { useReplyView } from './useReplyView.js'
import { useIsWaitingForRetry } from '../../services/chat/retryWait.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

/**
 * 一条角色消息：头像与名字、思考与联网的时间线、正文（括号里的旁白单独成色）、出错提示、来源、
 * 记忆更新的标记与操作按钮。等待回答时，头像下方是三个轻轻闪动的点。
 */
export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  character,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
  grouped = false,
}: {
  sessionId: string
  message: AssistantMessageType
  /** 这段对话的角色 */
  character: Character
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
  /** 紧接在同一位角色的上一条消息之后：不再重复头像与名字 */
  grouped?: boolean
}) {
  const t = useTranslate()
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  // 故事模式的回答不显示引用角标（来源仍可在来源面板里查看）
  const answer = refused || !view.answer ? null : displayAnswer(view.answer, message)
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const copyText = responseText || notice?.text
  // 还没有任何输出：服务满载时会稍等自动重试，这段时间可能有好几秒。
  // 开着深度思考时标题已经是「正在思考」，不再画三个点，但排队的说明一样要给
  const pending = streaming && view.steps.length === 0 && !view.answer
  const waiting = pending && !message.thinking
  const summaryEntry = `${message.id}-summary`
  // 回答还在生成时没有操作按钮；正被自动朗读的话，留一个朗读按钮用来暂停
  const speaking = useSpeechStatus(message.id) !== 'idle'
  return (
    <div className={clsx(styles.message, grouped && styles.grouped)}>
      {grouped ? null : <MessageAuthor character={character} />}
      {refused ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {pending && message.thinking ? (
        <QueuedHint replyId={message.id} className={styles.queuedLine} />
      ) : null}
      {answer ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={answer.markdown}
          loading={streaming}
          cacheKey={message.id}
          disableLink={false}
          sources={view.sources}
          narration
        />
      ) : null}
      {waiting ? (
        <div className={styles.waiting} role="status" aria-label={t('replyWaiting')}>
          {[0, 1, 2].map((index) => (
            <span key={index} className={styles.waitingDot} />
          ))}
          <QueuedHint replyId={message.id} />
        </div>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={styles.notice}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings('keys')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : notice.action === 'website' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={WEBSITE_KEY_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('keyManageOnWebsite')}
                </a>
              </>
            ) : notice.action === 'retry' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  disabled={busy}
                  onClick={() => regenerateReply(sessionId, message.id)}
                >
                  {t('retry')}
                </button>
              </>
            ) : null}
          </span>
        </div>
      ) : null}
      {!streaming && !refused && !answer && !notice && message.status === 'stopped' ? (
        // 回答还没开始就被停下：留一行小字，免得只剩一个名字
        <div className={styles.stoppedEmpty}>{t('replyStoppedEmpty')}</div>
      ) : null}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <button
          type="button"
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          aria-pressed={panelEntry === summaryEntry}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
          onKeyDown={closeSearchOnEscape}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </button>
      ) : null}
      {streaming && speaking ? (
        <SpeakButton speechKey={message.id} text={null} character={character} row />
      ) : null}
      {streaming ? null : (
        <div className={styles.bottom}>
          {/* 「记忆已更新」排在这一行的最前面；展开的明细另起一行（见 MemoryNote.module.css） */}
          <MemoryNote sessionId={sessionId} message={message} />
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          <MessageActions
            sessionId={sessionId}
            message={message}
            character={character}
            copyText={copyText}
            speechText={answer?.text}
            isLast={isLast}
            busy={busy}
            refused={refused}
          />
          {isLast && canContinueReply(message) ? (
            <Button
              variant="quiet"
              size="s"
              className={styles.continueButton}
              disabled={busy}
              onClick={() => {
                continueReply(sessionId, message.id)
              }}
            >
              <IconContinueOutline16 />
              {t('continueGenerating')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
})

/** 服务满载或限流、正按 Retry-After 等着重试时（见 agent.ts）说一声「排队中」；只是慢的时候不说 */
const QueuedHint = ({ replyId, className }: { replyId: string; className?: string }) => {
  const t = useTranslate()
  const shown = useIsWaitingForRetry(replyId)
  return shown ? (
    <span className={clsx(styles.waitingText, className)} role="status">
      {t('replyQueued')}
    </span>
  ) : null
}
