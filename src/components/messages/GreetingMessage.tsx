import type { Character } from '../../services/characters/types.js'
import { Markdown } from '../markdown/Markdown.js'
import { SpeakButton } from '../voice/SpeakButton.js'
import { MessageAuthor } from './MessageAuthor.js'
import styles from './AssistantMessage.module.css'

/**
 * 角色的开场白：显示在对话最上方，像它发来的第一条消息。它不在消息树里，
 * 所以没有重新生成、版本切换等操作，只有朗读。
 */
export const GreetingMessage = ({
  character,
  greeting,
  cacheKey,
}: {
  character: Character
  greeting: string
  cacheKey: string
}) => (
  <div className={styles.message} data-greeting>
    <MessageAuthor character={character} />
    <Markdown
      className="ds-assistant-message-main-content"
      content={greeting}
      loading={false}
      cacheKey={cacheKey}
      disableLink
      narration
    />
    <SpeakButton speechKey={`greeting:${cacheKey}`} text={greeting} character={character} row />
  </div>
)
