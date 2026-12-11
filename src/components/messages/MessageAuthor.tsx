import type { Character } from '../../services/characters/types.js'
import { CharacterAvatar } from '../characters/CharacterAvatar.js'
import styles from './MessageAuthor.module.css'

/** 角色消息上方的头像与名字：没有气泡，文字像正文一样排在名字下面 */
export const MessageAuthor = ({ character }: { character: Character }) => (
  <div className={styles.author}>
    <CharacterAvatar character={character} size={24} />
    <span className={styles.name}>{character.name}</span>
  </div>
)
