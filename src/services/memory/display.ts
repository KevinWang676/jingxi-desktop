/**
 * 记忆按「用户」做主语写下来：交给角色读的时候，这样最不会弄错是谁。
 * 给用户自己看时，句首的「用户」换成「你」——「记忆」页的标题就是「关于你」，读起来该是在说你。
 * 编辑框里也是这个说法，保存时再把句首的「你」换回「用户」。只动句首，句子中间的字不碰；英文不换。
 */
const LEADING_USER = /^用户(?![名数量群协体端])/

/** 给人看的说法：「用户养了一只猫」→「你养了一只猫」 */
export const memoryDisplayText = (text: string): string => text.replace(LEADING_USER, '你')

/**
 * 编辑后的文字还原成存储的说法。只有原来句首是「用户」、改完句首是「你」（不是「你们」）时才换回去；
 * 用户自己改写成别的样子（比如「我……」）就照原样保存。
 */
export const memoryStoredText = (edited: string, original: string): string =>
  LEADING_USER.test(original) && edited.startsWith('你') && !edited.startsWith('你们')
    ? `用户${edited.slice(1)}`
    : edited
