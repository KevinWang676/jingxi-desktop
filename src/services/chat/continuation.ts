/**
 * 「继续生成」的两种做法：
 * - 原样续写（鲸喜服务：请求带 continue_final_message，入口把它转成模型服务自己的续写方式）：已写出的部分
 *   作为最后一条回答，模型从它的末尾直接往下生成，衔接处与一次写完没有区别。
 * - 说明续写（其他服务，或服务端拒绝原生续写时）：已写出的部分作为上一条回答，再附一条说明请模型从最后几个字接着写。
 *   实测模型常把引用的末尾几个字再写一遍（Qwen3.8 在句中断开时 8 次里 4 次），所以续写开头先攒一小段，
 *   去掉与前文末尾重复的部分再显示。
 */

/** 说明续写时先攒这么多字，再判断开头是否重复了前文末尾 */
export const CONTINUE_HEAD = 48

/** 说明续写的提示：引用已写出部分的末尾几个字，点明断在哪里，模型就不会另起炉灶，也不会重复前文。 */
export const continueInstruction = (partial: string, zh: boolean) => {
  const tail = [...partial.trimEnd()].slice(-12).join('')
  return zh
    ? `继续。你上一条回答写到「${tail}」时中断了，请从这里接着往下写完：直接输出紧接在「${tail}」之后的文字，不要重复已经写过的内容，不要加任何开场白或说明。`
    : `Continue. Your previous reply was cut off at “${tail}”. Pick up right after “${tail}” and finish it: output only the text that follows, without repeating anything already written and without any preface or explanation.`
}

/**
 * 去掉续写开头与前文末尾重复的部分：续写以前文的某个结尾片段（至少两个字、含文字或数字）开头时，删去这个片段。
 * 例：前文「…那是某种」，续写「那是某种古老的力量」→「古老的力量」。没有重复时原样返回。
 */
export const trimRepeatedTail = (partial: string, text: string): string => {
  const before = partial.trimEnd()
  const body = text.trimStart()
  for (let size = Math.min(before.length, body.length); size >= 2; size--) {
    const piece = body.slice(0, size)
    if (before.endsWith(piece) && /[\p{L}\p{N}]/u.test(piece)) {
      return body.slice(size)
    }
  }
  return text
}
