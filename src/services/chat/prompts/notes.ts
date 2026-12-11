/**
 * 第 7 层：附在本轮提问上的说明，只在请求里、从不写入对话。
 * 只加在最新一条提问上：前面的消息不变，服务端的前缀缓存不受影响。
 */

/**
 * 搜索提示，附在本轮提问末尾。是一道保险：模型在聊过几轮之后可能不搜索就凭记忆回答天气、新闻等实时问题。
 * 实测（同一段对话）Qwen3.8 有无提示都会搜索（实时问题 24/24），闲聊、写作与建议都不搜（0/24）；
 * 短暂部署过的 Qwen4 没有提示时 16 次里只搜了 6 次，有提示后 16/16。
 * 只在「TA 来到我的世界」里使用：故事里的角色不查现实世界的事。
 */
export const searchNote = (zh: boolean) =>
  zh
    ? '（应用提示：如果这条消息涉及实时信息或你不确定的事实，先调用 web_search 再回答。）'
    : '(App note: if this message involves live information or facts you are unsure of, call web_search before answering.)'

/**
 * 场记：长对话里，离结尾近的指令最不容易被冲淡。从第 8 轮起在本轮提问末尾提醒一句角色是谁。
 * 目前关闭：要等忠实度测试集证明它确实减少了走样、又不会被模型照抄进回答，才随版本打开。
 */
export const STAGE_NOTE_ENABLED = false
/** 从对话的第几轮开始附上场记（第 1 轮是第一条提问） */
export const STAGE_NOTE_FROM_ROUND = 8

export const stageNote = (name: string, zh: boolean) =>
  zh
    ? `（场记：你是${name}。按 TA 的性格和说话方式回应，保持自己的立场。）`
    : `(Stage note: you are ${name}. Respond with their personality and way of speaking, and hold your own ground.)`

/**
 * 本轮提问要不要附场记：round 是这条提问在对话里的轮次（之前完整的轮数 + 1）。
 * enabled 缺省取全局开关，测试时可以显式传入。
 */
export const stageNoteFor = (
  name: string,
  round: number,
  zh: boolean,
  enabled: boolean = STAGE_NOTE_ENABLED
): string => (enabled && round >= STAGE_NOTE_FROM_ROUND && name ? stageNote(name, zh) : '')
