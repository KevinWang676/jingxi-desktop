import clsx from 'clsx'
import type { CSSProperties } from 'react'
import { useAvatarUrl } from '../../services/characters/avatars.js'
import { tintFromId } from '../../services/characters/tint.js'
import type { Character } from '../../services/characters/types.js'
import { AppLogo } from '../base/AppLogo.js'
import styles from './CharacterAvatar.module.css'

/**
 * 角色头像，圆形。有图片用图片（居中裁切）；没有图片时，内置的鲸喜用鲸鱼标志，其余用名字的第一个字，
 * 底色是这个角色自己的色调（按 ID 取的稳定色相）。
 * 角色栏、标题栏、每条消息与档案面板都用它，保证同一个角色处处是同一张脸。
 */
export const CharacterAvatar = ({
  character,
  size = 32,
  className,
}: {
  character: Pick<Character, 'name' | 'avatar' | 'builtin'> & { id?: string }
  size?: number
  className?: string
}) => {
  const url = useAvatarUrl(character.avatar)
  const style = { width: size, height: size }
  if (url) {
    return (
      <img
        className={clsx(styles.avatar, className)}
        style={style}
        src={url}
        alt=""
        width={size}
        height={size}
        decoding="async"
        draggable={false}
      />
    )
  }
  if (character.builtin) {
    return (
      <span className={clsx(styles.avatar, className)} style={style} aria-hidden>
        <AppLogo size={size} />
      </span>
    )
  }
  return (
    <span
      className={clsx(styles.avatar, styles.monogram, className)}
      style={
        {
          ...style,
          fontSize: Math.round(size * 0.42),
          '--jx-tint': tintFromId(character.id ?? character.name),
        } as CSSProperties
      }
      aria-hidden
    >
      {[...character.name.trim()][0] ?? '?'}
    </span>
  )
}
