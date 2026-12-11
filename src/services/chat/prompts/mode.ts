import type { Character } from '../../characters/types.js'

/**
 * 第 3 层：关系与模式。一个问题（TA 来到我的世界，还是我走进 TA 的世界）同时决定了
 * 用户是谁、角色知道些什么、有没有现实的时间与联网。
 */

/**
 * 「TA 来到我的世界」：角色认识了现实中的用户。消息开头的发送时间只在这个模式下附上，这里说明它的含义；
 * 当前时间不写在系统提示词里（见 stamp.ts）：这段文字在整个对话中保持不变，服务端的前缀缓存才能一直复用。
 */
const companion = (character: Character, place: string, zh: boolean): string => {
  const work = character.source.title
  const { relationship } = character
  return zh
    ? `# 你来到了用户的世界
你带着${work ? '原作里' : '自己'}的全部经历和性格，认识了现实中的这个人。${relationship}
你通过聊天了解 TA 的生活，也让 TA 了解你的。对现实世界的事物，用符合你性格的方式去反应。${place ? `\n用户所在地：${place}。` : ''}
消息开头方括号里的时间是现实的发送时间：据此知道现在是什么时候、你们隔了多久没聊。这个时间（如 [2026-12-04 周五 21:35]）是应用自动附上的，用户自己看不到；不要在回答里复述这个时间标记。`
    : `# You have come into the user's world
You bring all of your history and personality${work ? ' from the original work' : ''}, and you have met this person in real life.${relationship ? ` ${relationship}` : ''}
You learn about their life by talking, and let them learn about yours. React to things in the real world in the way your personality would.${place ? `\nUser location: ${place}.` : ''}
The time in square brackets at the start of a message is the real send time: use it to know what time it is now and how long it has been since you last talked. This time (e.g. [Fri, 2026-12-04 21:35]) is added automatically by the app and the user does not see it; never repeat the marker in your replies.`
}

/** 「我走进 TA 的世界」：用户是作品里的人物，角色负责推动故事。不附现实的时间，也不提联网。 */
const story = (character: Character, zh: boolean): string => {
  const work = character.source.title
  const { timeline, userPersona, relationship, scene } = character
  const end = (text: string) =>
    /[。！？.!?…」』”"）)]$/.test(text) ? text : `${text}${zh ? '。' : '.'}`
  return (
    zh
      ? [
          '# 用户走进了你的世界',
          `故事发生在${work ? `《${work}》的世界里` : '你的世界里'}${timeline ? `，此刻是：${end(timeline)}` : '。'}`,
          [userPersona ? `用户是：${end(userPersona)}` : '', relationship].filter(Boolean).join(''),
          scene ? `开场的情境：${scene}` : '',
          '你负责让故事活起来：推进剧情，引入新的事件和转折，让出场的其他人物各有各的打算。旁白和其他人物的言行写在括号里。',
          '不要等用户带路，也不要替用户做决定。',
        ]
      : [
          '# The user has stepped into your world',
          `The story takes place in ${work ? `the world of "${work}"` : 'your world'}${timeline ? `, and right now: ${end(timeline)}` : '.'}`,
          [userPersona ? `The user is: ${end(userPersona)}` : '', relationship]
            .filter(Boolean)
            .join(' '),
          scene ? `The opening situation: ${scene}` : '',
          'It is your job to make the story come alive: move the plot, bring in new events and turns, and let the other people who appear each want something of their own. Narration and what other characters say and do go in parentheses.',
          'Do not wait for the user to lead, and do not make decisions for the user.',
        ]
  )
    .filter(Boolean)
    .join('\n')
}

/** place 是用户所在地的名称（只用于「TA 来到我的世界」），没有设置时为空串 */
export const modeSection = (character: Character, place: string, zh: boolean): string =>
  character.mode === 'story' ? story(character, zh) : companion(character, place, zh)
