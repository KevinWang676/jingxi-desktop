import { useEffect, useRef } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { updateCharacter } from '../../services/characters/store.js'
import { LIMITS, type Character } from '../../services/characters/types.js'
import { desktop } from '../../services/desktop.js'
import { useKeyStatus } from '../../services/keyStatus.js'
import {
  updateVoice,
  useDefaultVoice,
  useVoiceOf,
  useVoices,
  voiceAvailable,
} from '../../services/voice/library.js'
import { stopSpeech, stopSpeechOf } from '../../services/voice/player.js'
import { clampSpeed, previewLineOf } from '../../services/voice/resolve.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { Switch } from '../base/Switch.js'
import { ClipPlayButton } from '../voice/ClipPlayButton.js'
import { PreviewButton } from '../voice/PreviewButton.js'
import { SpeedSlider } from '../voice/SpeedSlider.js'
import { VoiceUpload } from '../voice/VoiceUpload.js'
import voiceStyles from '../voice/Voice.module.css'
import { Field, TextField } from './fields.js'
import styles from './ProfilePanel.module.css'

/** 选择器里「使用默认声音」那一项的值；声音的 ID 不会是空串 */
const USE_DEFAULT = ''

/**
 * 档案面板的「声音」页：这个角色用哪个声音说话（对应 Character.voice）。
 * 从声音库里选一个，或上传一段录音；可以填上录音里说的话（对照着听录音写）、调语速、试听。
 * 没有自己的声音时用设置里的默认声音。这里的修改立即保存。
 * 还没有任何可用的声音时，消息下面不显示朗读按钮；选择框里写着「还没有设置」，下面就是上传录音的地方。
 */
export const CharacterVoiceTab = ({ character }: { character: Character }) => {
  const t = useTranslate()
  const voices = useVoices((state) => state.voices)
  const defaultVoice = useDefaultVoice()
  const resolved = useVoiceOf(character)
  const serviceOff = useKeyStatus((state) => state.info?.services.voice === false)
  const { voice } = character
  const own = voices.find((item) => item.id === voice.clipId)
  /** 每次试听换一句台词 */
  const previewCount = useRef(0)

  const save = (patch: Partial<Character['voice']>) =>
    updateCharacter(character.id, { voice: { ...voice, ...patch } }, 'user')

  const previewKey = `preview:character:${character.id}`
  // 离开这一页时停掉试听
  useEffect(() => () => stopSpeechOf(previewKey), [previewKey])

  if (!voiceAvailable) {
    return <div className={styles.placeholder}>{t('voiceDesktopOnly')}</div>
  }

  return (
    <div className={styles.settings} data-character={character.id}>
      {serviceOff ? (
        <div className={voiceStyles.notice} role="status">
          {t('voiceServiceOff')}
        </div>
      ) : null}

      <div className={styles.group}>
        <div className={styles.groupTitle}>{t('voiceTabTitle')}</div>
        <div className={styles.groupHint}>{t('voiceTabDescription')}</div>
        <Select
          ariaLabel={t('voiceTabTitle')}
          className={voiceStyles.select}
          value={own ? own.id : USE_DEFAULT}
          options={[
            {
              value: USE_DEFAULT,
              label: defaultVoice
                ? t('voiceUseDefaultNamed', { name: defaultVoice.name })
                : t('voiceUseDefaultNone'),
            },
            ...voices.map((item) => ({ value: item.id, label: item.name })),
          ]}
          onChange={(value) => {
            const picked = voices.find((item) => item.id === value)
            // 换成另一个声音时，语速从这个声音自己的语速开始
            save(picked ? { clipId: picked.id, speed: clampSpeed(picked.speed) } : { clipId: null })
          }}
        />
        <div className={styles.actions}>
          <PreviewButton
            speechKey={previewKey}
            voice={resolved}
            getText={() => previewLineOf(character, t('voiceDefaultLine'), previewCount.current++)}
          />
          {own ? (
            // 原声：不经过声音服务，对照着填「录音里说的话」
            <ClipPlayButton key={own.id} load={() => desktop?.voice.loadClip(own.id)} />
          ) : null}
          {own ? (
            <Button variant="quiet" size="m" onClick={() => save({ clipId: null })}>
              {t('voiceRemove')}
            </Button>
          ) : null}
        </div>
        {own && !own.builtin ? (
          <Field label={t('voiceTranscript')}>
            <TextField
              key={own.id}
              value={own.transcript}
              multiline
              maxLength={LIMITS.transcript}
              placeholder={t('voiceTranscriptPlaceholder')}
              ariaLabel={t('voiceTranscript')}
              onCommit={(transcript) => void updateVoice(own.id, { transcript: transcript.trim() })}
            />
          </Field>
        ) : null}
      </div>

      <div className={styles.group}>
        <div className={styles.groupTitle}>{t('voiceUploadTitle')}</div>
        <div className={styles.groupHint}>{t('voiceUploadHint')}</div>
        <VoiceUpload
          defaultName={t('voiceUploadDefaultName', { name: character.name }).slice(0, 40)}
          saveLabel={t('voiceSaveAndUse')}
          onSaved={(saved) => save({ clipId: saved.id, speed: clampSpeed(saved.speed) })}
        />
      </div>

      {/* 用默认声音时语速跟着设置里的默认语速走，这里不再多一个滑块 */}
      {own ? (
        <div className={styles.group}>
          <div className={styles.groupTitle}>{t('voiceSpeed')}</div>
          <SpeedSlider
            value={clampSpeed(voice.speed)}
            label={t('voiceSpeed')}
            onCommit={(speed) => save({ speed })}
          />
        </div>
      ) : null}

      {/* 还没有声音时自动朗读没有意义，等有了声音再出现 */}
      {resolved ? (
        <div className={styles.group}>
          <div className={styles.switchRow}>
            <div className={styles.switchText}>
              <div className={styles.switchLabel}>{t('voiceAutoplay')}</div>
              <div className={styles.groupHint}>{t('voiceAutoplayDescription')}</div>
            </div>
            <Switch
              checked={voice.autoplay}
              ariaLabel={t('voiceAutoplay')}
              onChange={(autoplay) => {
                save({ autoplay })
                if (!autoplay) {
                  stopSpeech()
                }
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}
