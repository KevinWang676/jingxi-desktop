import { useEffect } from 'react'
import { bindAutoplay } from '../../services/voice/autoplay.js'
import { initVoices } from '../../services/voice/library.js'
import { stopReply, useChatStore } from '../../services/chat/store.js'
import {
  isSpeaking,
  onVoiceNotice,
  stopSpeech,
  useVoicePlayer,
} from '../../services/voice/player.js'
import { escapeAction } from '../../utils/escape.js'
import { showToast } from '../base/toastState.js'
import { openProfilePanel } from '../characters/profilePanelState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { VoiceKeySheet } from './VoiceKeySheet.js'
import { openVoiceKeySheet, useVoiceUi } from './voiceUiState.js'

/**
 * 朗读在界面上的落脚点，整个应用只挂一次：读入声音库、旁听对话以便自动朗读、
 * 把朗读模块的提示接到界面（轻提示、密钥弹层、档案面板的声音页、密钥设置），并让 Esc 停止朗读
 * （没有声音时停止正在生成的回答，顺序见 utils/escape.ts）。
 */
export const VoiceHost = () => {
  const keySheet = useVoiceUi((state) => state.keySheet)

  useEffect(() => {
    void initVoices()
    const unbindAutoplay = bindAutoplay()
    const unbindNotice = onVoiceNotice((notice) => {
      if (notice.type === 'toast') {
        showToast(notice.message)
      } else if (notice.type === 'need-key') {
        openVoiceKeySheet()
      } else if (notice.type === 'need-voice') {
        // 声音页顶部写着「给 TA 一个声音」
        openProfilePanel('voice')
      } else {
        // 密钥被拒绝：打开「密钥与服务」，那里会显示密钥的状态
        openSettings('keys')
      }
    })
    // Esc 一次只做一件事：有菜单、弹窗或正在编辑的输入框时归它们；否则先停朗读，没有声音再停正在生成的回答。
    // 这个监听在应用启动时就挂上，排在各个弹窗自己的监听之前：此刻弹窗还在页面上，据此判断这一下归谁。
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      const target = event.target instanceof HTMLElement ? event.target : null
      const { activeId, streaming } = useChatStore.getState()
      const { status } = useVoicePlayer.getState()
      const action = escapeAction({
        defaultPrevented: event.defaultPrevented,
        composing: event.isComposing,
        overlayOpen:
          document.querySelector(
            '[role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"]'
          ) !== null,
        inEditor:
          target !== null &&
          (target.isContentEditable ||
            (target.matches('input, textarea, select') && !target.matches('[data-chat-input]'))),
        speaking: isSpeaking(status),
        streaming: activeId !== null && Object.hasOwn(streaming, activeId),
      })
      if (action === 'stop-speech') {
        stopSpeech()
      } else if (action === 'stop-reply' && activeId !== null) {
        stopReply(activeId)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      unbindAutoplay()
      unbindNotice()
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  return keySheet ? <VoiceKeySheet /> : null
}
