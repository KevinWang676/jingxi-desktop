/**
 * 当前画面该用哪张聊天背景，只做纯计算。先后顺序：
 *   1. 这段对话自己指定的（null 表示明确不用背景）；
 *   2. 这个角色的默认背景——和它的新对话从这张开始，没有单独指定背景的旧对话也跟着它；
 *   3. 全局的默认背景。
 * 指向的图片已从图库删除时，当作没有指定，顺着往下找。
 */
export const resolveBackgroundId = ({
  own,
  characterDefault,
  globalDefault,
  ids,
}: {
  /** 对话自己的设置：undefined 跟随默认，null 不使用背景；新对话页还没有对话，传 undefined */
  own: string | null | undefined
  /** 对话所属角色（新对话页为当前选中的角色）的默认背景 */
  characterDefault: string | null | undefined
  globalDefault: string | null
  /** 图库里现有的背景 */
  ids: readonly string[]
}): string | null => {
  if (own === null) {
    return null
  }
  for (const candidate of [own, characterDefault, globalDefault]) {
    if (typeof candidate === 'string' && ids.includes(candidate)) {
      return candidate
    }
  }
  return null
}

/** 「跟随默认」实际会显示的背景：角色的默认背景优先，其次是全局默认；都没有时为 null */
export const inheritedBackgroundId = (
  characterDefault: string | null | undefined,
  globalDefault: string | null,
  ids: readonly string[]
): string | null => resolveBackgroundId({ own: undefined, characterDefault, globalDefault, ids })
