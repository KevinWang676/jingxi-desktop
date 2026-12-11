import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useCharacter, useCharacters } from '../../services/characters/store.js'
import { tintStyle, useCharacterTint } from '../../services/characters/tintHooks.js'
import { JINGXI_ID } from '../../services/characters/types.js'
import { getNewChatGreeting, setNewChatIncognito, useChatStore } from '../../services/chat/store.js'
import { useSettings } from '../../services/settings.js'
import { splitClauses } from '../../utils/format.js'
import { AppLogo } from '../base/AppLogo.js'
import { IconPlusOutline16 } from '../base/icons.js'
import { CharacterAvatar } from '../characters/CharacterAvatar.js'
import { NewCharacterDialog } from '../characters/NewCharacterDialog.js'
import { WelcomeDiaryLine } from '../diary/WelcomeDiaryLine.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { GreetingMessage } from '../messages/GreetingMessage.js'
import { ChatHeader } from './ChatHeader.js'
import { MobileHeader } from './MobileHeader.js'
import { IconIncognitoOutline16 } from '../base/shellIcons.js'
import styles from './Welcome.module.css'

/** 按钟点问候：清晨到深夜，各有一句 */
/** 超过这么多字的开场白不用大号的问候字 */
const LONG_GREETING = 18

const greetingFor = (hour: number): TranslationKey =>
  hour >= 5 && hour < 11
    ? 'welcomeMorning'
    : hour >= 11 && hour < 13
      ? 'welcomeNoon'
      : hour >= 13 && hour < 18
        ? 'welcomeAfternoon'
        : hour >= 18 && hour < 23
          ? 'welcomeEvening'
          : 'welcomeLateNight'

/** 当前钟点；窗口回到前台时与每隔几分钟更新，欢迎页开着过了饭点也会换一句问候 */
const useHour = () => {
  const [hour, setHour] = useState(() => new Date().getHours())
  useEffect(() => {
    const update = () => setHour(new Date().getHours())
    const timer = setInterval(update, 5 * 60 * 1000)
    window.addEventListener('focus', update)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [])
  return hour
}

/**
 * 新对话页，和当前选中的角色开始一段对话。
 * - 鲸喜：标志与按钟点的问候（设置了称呼时带上称呼）；第一次见面时换成它的自我介绍。
 * - 其他角色：头像、名字、一句话介绍，开场白已经写在页面上——发出第一条消息后，它就是这段对话的开头。
 * 输入框下面可以把这段对话设为无痕聊天：发出第一条消息时定下来，之后不能改。
 * 还只有鲸喜一个角色时，鲸喜的新对话页最下面多一行邀请：和喜欢的角色聊天（打开「新角色」）。
 * 角色栏末尾的 + 是同一个入口，但第一次用的人不一定看得出来；有了第二个角色，这一行就不再出现。
 * 桌面端居中；移动端输入框吸底。
 */
export const Welcome = ({ siderCollapsed }: { siderCollapsed: boolean }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const hour = useHour()
  const character = useCharacter()
  const userName = useSettings((state) => state.userName.trim())
  const zh = useSettings((state) => state.locale === 'zh-CN')
  // 与发送第一条消息时取的开场白是同一个来源（见 getNewChatGreeting）
  const greeting = useChatStore((state) => getNewChatGreeting(character, state, userName))
  const incognito = useChatStore((state) => state.newChatIncognito)
  const name = userName ? `${zh ? '，' : ', '}${userName}` : ''
  const isJingxi = character.id === JINGXI_ID
  const tint = useCharacterTint(character)
  const onlyJingxi = useCharacters((state) => state.characters.length <= 1)
  const [inviting, setInviting] = useState(false)
  return (
    <div className={styles.container}>
      {isMobile ? (
        <MobileHeader title={character.name} character={character} />
      ) : (
        <ChatHeader character={character} siderCollapsed={siderCollapsed} incognito={incognito} />
      )}
      <div className={styles.welcome}>
        {isJingxi ? (
          <div
            className={clsx(
              styles.greeting,
              // 长的开场白（日记里的话头、第一次见面的那句）用小一号的字，不排成两行大字
              [...(greeting || '')].length > LONG_GREETING && styles.greetingLong
            )}
          >
            <AppLogo size={isMobile ? 48 : 56} className={styles.logo} />
            <span>
              {/* 逐个小句排：折行落在标点后面，不把一个词拆在两行 */}
              {splitClauses(greeting || t(greetingFor(hour), { name })).map((clause, index) => (
                <span key={index} className={styles.clause}>
                  {clause}
                </span>
              ))}
            </span>
          </div>
        ) : (
          <div className={styles.intro}>
            <CharacterAvatar character={character} size={72} />
            <div className={styles.introName}>{character.name}</div>
            {character.tagline ? (
              <div className={styles.introTagline}>{character.tagline}</div>
            ) : null}
            {/* 故事模式：开场前说清楚这是一段故事、你在里面是谁 */}
            {character.mode === 'story' ? (
              <div className={clsx('jx-tinted', styles.storyCue)} style={tintStyle(tint)}>
                <span className={styles.storyTag}>{t('storyTag')}</span>
                {character.userPersona ? (
                  <span className={styles.storyRole}>
                    {t('storyRole', { persona: character.userPersona })}
                  </span>
                ) : null}
              </div>
            ) : null}
            {greeting ? (
              <div className={styles.firstWords}>
                <GreetingMessage
                  character={character}
                  greeting={greeting}
                  cacheKey={`${character.id}-new-greeting`}
                />
              </div>
            ) : (
              <div className={styles.introHint}>{t('characterNoGreeting')}</div>
            )}
          </div>
        )}
        {/* 鲸喜最新一篇还没读的日记里的一句话，点开就是那一篇 */}
        {isJingxi ? <WelcomeDiaryLine character={character} /> : null}
        <ChatInput sessionId={null} character={character} />
        <div className={styles.incognito}>
          <button
            type="button"
            className={clsx(styles.incognitoToggle, incognito && styles.incognitoOn)}
            aria-pressed={incognito}
            onClick={() => setNewChatIncognito(!incognito)}
          >
            <IconIncognitoOutline16 />
            {t('incognitoChat')}
          </button>
          <span className={styles.incognitoHint}>
            {t(incognito ? 'incognitoDescription' : 'incognitoOffer')}
          </span>
        </div>
        {isJingxi && onlyJingxi ? (
          <button type="button" className={styles.invite} onClick={() => setInviting(true)}>
            <span className={styles.inviteMark}>
              <IconPlusOutline16 />
            </span>
            <span className={styles.inviteText}>
              <span className={styles.inviteLabel}>{t('welcomeInvite')}</span>
              <span className={styles.inviteHint}>{t('welcomeInviteHint')}</span>
            </span>
          </button>
        ) : null}
        {isMobile ? <div className={styles.caveat}>{t('contentCaveat')}</div> : null}
      </div>
      {inviting ? <NewCharacterDialog onClose={() => setInviting(false)} /> : null}
    </div>
  )
}
