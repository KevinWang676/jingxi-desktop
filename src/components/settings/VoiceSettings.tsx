import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatSize } from '../../services/attachments.js'
import { useCharacter } from '../../services/characters/store.js'
import { JINGXI_ID } from '../../services/characters/types.js'
import { desktop } from '../../services/desktop.js'
import { useKeyStatus } from '../../services/keyStatus.js'
import {
  setAutoplayDefault,
  setDefaultSpeed,
  setDefaultVoice,
  useVoiceDefaults,
} from '../../services/voice/defaults.js'
import {
  removeVoice,
  updateVoice,
  useDefaultVoice,
  useVoices,
  voiceAvailable,
  type VoiceMeta,
} from '../../services/voice/library.js'
import { stopPreviews } from '../../services/voice/player.js'
import { previewLineOf } from '../../services/voice/resolve.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
import { PreviewButton } from '../voice/PreviewButton.js'
import { SpeedSlider } from '../voice/SpeedSlider.js'
import { VoiceUpload } from '../voice/VoiceUpload.js'
import voiceStyles from '../voice/Voice.module.css'
import styles from './Settings.module.css'

const NONE = ''

/**
 * 设置 › 通用 › 声音：默认声音与默认语速（没有自己声音的角色用它们）、新角色是否自动朗读，
 * 声音库的管理（改名、试听、删除、添加），以及朗读缓存（占用多大、清除）。
 * 声音凭鲸喜密钥使用，这里没有单独的密钥或地址；密钥停用了声音时在最上面说明。
 */
export const VoiceSettings = () => {
  const t = useTranslate()
  const voices = useVoices((state) => state.voices)
  const defaultSpeed = useVoiceDefaults((state) => state.defaultSpeed)
  const autoplayDefault = useVoiceDefaults((state) => state.autoplayDefault)
  const defaultVoice = useDefaultVoice()
  // 试听默认声音时说鲸喜的一句话
  const jingxi = useCharacter(JINGXI_ID)
  const [adding, setAdding] = useState(false)
  const serviceOff = useKeyStatus((state) => state.info?.services.voice === false)

  // 关掉设置时停掉试听
  useEffect(() => stopPreviews, [])

  if (!voiceAvailable) {
    return null
  }
  const line = () => previewLineOf(jingxi, t('voiceDefaultLine'))

  return (
    <>
      <div className={clsx(styles.group, styles.groupApart)}>
        <div className={styles.groupTitle}>{t('settingsVoiceGroup')}</div>
        {serviceOff ? (
          <div className={voiceStyles.notice} role="status">
            {t('voiceServiceOff')}
          </div>
        ) : null}
        <div className={clsx(styles.cell, styles.row, styles.wrapCell)}>
          <div className={styles.text}>
            <div className={styles.label}>{t('voiceDefault')}</div>
            <div className={styles.description}>{t('voiceDefaultDescription')}</div>
          </div>
          <div className={styles.cellActions}>
            <PreviewButton
              speechKey="preview:default"
              voice={defaultVoice ? { voiceId: defaultVoice.id, speed: defaultSpeed } : null}
              getText={line}
            />
            <Select
              ariaLabel={t('voiceDefault')}
              className={styles.voiceSelect}
              value={defaultVoice?.id ?? NONE}
              placeholder={t('voiceDefaultNone')}
              disabled={voices.length === 0}
              options={[
                { value: NONE, label: t('voiceDefaultNone') },
                ...voices.map((voice) => ({ value: voice.id, label: voice.name })),
              ]}
              onChange={(value) => setDefaultVoice(value === NONE ? null : value)}
            />
          </div>
        </div>
        {/* 默认语速只作用于默认声音：还没选默认声音时不出现 */}
        {defaultVoice ? (
          <div className={clsx(styles.cell, styles.row, styles.wrapCell)}>
            <div className={styles.text}>
              <div className={styles.label}>{t('voiceDefaultSpeed')}</div>
            </div>
            <SpeedSlider
              className={styles.speedSlider}
              value={defaultSpeed}
              label={t('voiceDefaultSpeed')}
              onCommit={setDefaultSpeed}
            />
          </div>
        ) : null}
        <div className={clsx(styles.cell, styles.row)}>
          <div className={styles.text}>
            <div className={styles.label}>{t('voiceAutoplay')}</div>
            <div className={styles.description}>{t('voiceAutoplayDefaultDescription')}</div>
          </div>
          <Switch
            checked={autoplayDefault}
            ariaLabel={t('voiceAutoplay')}
            onChange={setAutoplayDefault}
          />
        </div>
        <div className={clsx(styles.cell, styles.row)}>
          <div className={styles.text}>
            <div className={styles.label}>{t('voiceLibrary')}</div>
            <div className={styles.description}>{t('voiceLibraryDescription')}</div>
          </div>
          <Button
            variant="outlined"
            size="m"
            className={styles.cellButton}
            aria-expanded={adding}
            onClick={() => setAdding((value) => !value)}
          >
            {t(adding ? 'cancel' : 'voiceLibraryAdd')}
          </Button>
        </div>
        {adding ? (
          <div className={styles.voiceAdd}>
            <div className={styles.description}>{t('voiceUploadHint')}</div>
            <VoiceUpload
              defaultName=""
              saveLabel={t('voiceSaveToLibrary')}
              onSaved={(voice) => {
                setAdding(false)
                // 这是第一个声音时，顺手把它设为默认：否则保存了却还是读不出来
                if (!defaultVoice) {
                  setDefaultVoice(voice.id)
                }
              }}
            />
          </div>
        ) : null}
        {voices.length > 0 ? (
          <ul className={styles.voices}>
            {voices.map((voice) => (
              <VoiceRow key={voice.id} voice={voice} getText={line} />
            ))}
          </ul>
        ) : adding ? null : (
          <div className={styles.voicesEmpty}>{t('voiceLibraryEmpty')}</div>
        )}
        <SpeechCacheRow />
      </div>
    </>
  )
}

/**
 * 朗读缓存：读过的句子存在本机（主进程的 cache/tts），这里显示占用多大、可以清除。
 * 删除声音时它读过的句子随之删除，删除全部对话时整个缓存一起清空。
 */
const SpeechCacheRow = () => {
  const t = useTranslate()
  const [size, setSize] = useState<number | null>(null)
  const [clearing, setClearing] = useState(false)
  const [cleared, setCleared] = useState(false)
  // 删除声音时它读过的句子也删了：声音库变了就重新看一次大小
  const voiceCount = useVoices((state) => state.voices.length)

  useEffect(() => {
    let alive = true
    void desktop?.voice
      .cacheSize()
      .then((bytes) => alive && setSize(bytes))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [voiceCount])

  const clear = async () => {
    setClearing(true)
    try {
      await desktop?.voice.clearCache()
      setSize(0)
      setCleared(true)
      showToast({ key: 'voiceCacheCleared' })
    } catch {
      showToast({ key: 'voiceCacheClearFailed', type: 'error' })
    } finally {
      setClearing(false)
    }
  }

  // 还没读过任何句子：没有可清除的，这一行不出现（缓存有上限，满了自动删最早的）。刚清除过的留着，免得一点就消失
  if (!size && !cleared) {
    return null
  }

  return (
    <div className={clsx(styles.cell, styles.row)}>
      <div className={styles.text}>
        <div className={styles.label}>{t('voiceCache')}</div>
        <div className={styles.description}>
          {t('voiceCacheDescription', { size: size === null ? '…' : formatSize(size) })}
        </div>
      </div>
      <Button
        variant="outlined"
        size="m"
        className={styles.cellButton}
        disabled={!size || clearing}
        onClick={() => void clear()}
      >
        {t('voiceCacheClear')}
      </Button>
    </div>
  )
}

/** 声音库里的一行：名字（点进去直接改）、时长、试听、删除（要再点一次确认） */
const VoiceRow = ({ voice, getText }: { voice: VoiceMeta; getText: () => string }) => {
  const t = useTranslate()
  const [name, setName] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const commit = () => {
    const next = name?.trim()
    if (next && next !== voice.name) {
      void updateVoice(voice.id, { name: next }).catch(() =>
        showToast({ key: 'voiceSaveFailed', type: 'error' })
      )
    }
    setName(null)
  }

  return (
    <li className={styles.voice}>
      <input
        className={clsx('jx-input', styles.voiceName)}
        value={name ?? voice.name}
        maxLength={40}
        readOnly={voice.builtin === true}
        aria-label={t('voiceUploadName')}
        onChange={(event) => setName(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return
          }
          if (event.key === 'Enter') {
            event.currentTarget.blur()
          } else if (event.key === 'Escape') {
            // 只放弃这次改名，不关闭设置
            event.stopPropagation()
            setName(null)
            event.currentTarget.blur()
          }
        }}
      />
      <span className={styles.voiceMeta}>
        {t('voiceDuration', { seconds: (voice.durationMs / 1000).toFixed(1) })}
        {voice.builtin ? ` · ${t('voiceBuiltin')}` : ''}
      </span>
      <PreviewButton
        speechKey={`preview:voice:${voice.id}`}
        voice={{ voiceId: voice.id, speed: voice.speed }}
        getText={getText}
        label={voice.name}
      />
      {voice.builtin ? null : (
        <Button
          variant={confirming ? 'dangerOutlined' : 'quiet'}
          size="s"
          className={styles.voiceDelete}
          aria-label={`${t(confirming ? 'voiceDeleteConfirm' : 'delete')} · ${voice.name}`}
          onClick={() => {
            window.clearTimeout(timer.current)
            if (!confirming) {
              setConfirming(true)
              timer.current = window.setTimeout(() => setConfirming(false), 4000)
              return
            }
            void removeVoice(voice.id).catch(() =>
              showToast({ key: 'voiceDeleteFailed', type: 'error' })
            )
          }}
        >
          {t(confirming ? 'voiceDeleteConfirm' : 'delete')}
        </Button>
      )}
    </li>
  )
}
