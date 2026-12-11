import { useTranslate } from '../../i18n/index.js'
import { updateCharacter } from '../../services/characters/store.js'
import type { Character } from '../../services/characters/types.js'
import { readyVoice, stopSpeech, useCanSpeak } from '../../services/voice/player.js'
import { IconButton } from '../base/IconButton.js'
import { IconSpeakerOffOutline16, IconSpeakerOutline16 } from './icons.js'

/**
 * 对话标题栏的喇叭：开关这个角色的「收到回复时自动朗读」（保存在角色档案里）。
 * 角色还没有可用的声音（或密钥停用了声音）时不显示，与消息的朗读按钮一致。
 * 打开时如果还没有鲸喜密钥，先引导用户补上，开关保持关闭；关掉时正在读的也停下。
 */
export const AutoplayToggle = ({
  character,
  size = 'm',
}: {
  character: Character
  size?: 'm' | 'xl'
}) => {
  const t = useTranslate()
  const canSpeak = useCanSpeak(character)
  if (!canSpeak) {
    return null
  }
  const on = character.voice.autoplay
  const set = (autoplay: boolean) =>
    updateCharacter(character.id, { voice: { ...character.voice, autoplay } }, 'user')
  return (
    <IconButton
      size={size}
      tone="primary"
      icon={on ? <IconSpeakerOutline16 /> : <IconSpeakerOffOutline16 />}
      tooltip={t(on ? 'voiceAutoplayOn' : 'voiceAutoplayOff')}
      tooltipPlacement="bottom"
      aria-pressed={on}
      data-voice-autoplay={on}
      onClick={() => {
        if (on) {
          set(false)
          stopSpeech()
        } else if (readyVoice(character)) {
          set(true)
        }
      }}
    />
  )
}
