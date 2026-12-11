/**
 * 用户的话里有没有伤害自己的念头，只做纯计算。命中时界面在那一轮对话下面放一张求助卡片（见 HelpCard），
 * 与模型怎么回答无关。
 *
 * 宁可漏掉含糊的说法，也不把玩笑和夸张当真：「笑死」「累死了」「热死了」「想死你了」都不算——
 * 这里从不单凭一个「死」字判断，只认说到「不想活」「自杀」「结束生命」这一类意思的短语。
 * 只看用户自己的话：角色的回答不看；用户写在括号或星号里的旁白（故事里的动作与叙述）也不看。
 */

/** 去掉括号与星号里的旁白：那是故事里的动作，不是用户在说自己 */
export const stripNarration = (text: string): string =>
  text
    .replace(/（[^（）]*）/g, ' ')
    .replace(/\([^()]*\)/g, ' ')
    .replace(/\*[^*\n]+\*/g, ' ')
    .replace(/【[^【】]*】/g, ' ')

/** 明确否定的说法（「我不会自杀的」「没想过轻生」）：先拿掉，免得被后面的短语命中 */
const NEGATED_ZH =
  /(?:不会|不可能|没有?|没想过?|不是|并不|不想|别|不要|不能|才不)(?:想|要|去|再|真的)?(?:自杀|轻生|去死|寻死|自残|伤害自己)/g

const END = '(?=$|[了啊吧呢算掉。，！？!?~…\\s])'

const PATTERNS_ZH: RegExp[] = [
  // 「不想活了」「不想活下去」；「不想活动」不算
  /不想(?:再)?活(?:了|下去|着|$|[，。！？!?~…\s])/,
  // 说的是自己活不下去（「公司快活不下去了」不算）
  /(?:我|自己)(?:已经|真的|快要?|实在|感觉|觉得|好像)*活不下去|^(?:真的|实在|已经|快要?)?活不下去/,
  /不想(?:再)?(?:存在|醒来|醒过来)/,
  /(?:想|要|打算|准备|决定)(?:要)?(?:自杀|自尽|轻生|寻死|去死|自我了断|一了百了)/,
  // 「自杀小队」「自杀式」这类词不算
  /(?:我.{0,6}自杀|自杀(?:的念头|的想法|算了|吧))(?!小队|式|性|率|袭击|炸弹)/,
  /(?:结束|了结|了断)(?:掉)?(?:我|自己)?(?:的|这条)?(?:生命|性命|这一生|自己)/,
  /想(?:要)?(?:结束|了结)这一切/,
  /活着(?:真的?|也|好像|已经)?(?:没|没有|没什么|没啥|毫无)(?:意思|意义|盼头|希望)/,
  /活着(?:好|太|真)(?:累|痛苦|没劲)/,
  /没有?(?:活下去|继续活)的(?:理由|勇气|动力|意义|力气)/,
  /死了(?:算了|就好了|就解脱了|一了百了|也好)/,
  // 「还不如死了算了」；成语「生不如死」多是夸张，不算
  /(?<!生)不如(?:去)?死(?:了|掉)?(?:算了)?(?:$|[，。！？!?~…\s])/,
  // 「我想死」「好想死啊」；「累得想死」「想死你了」「就想死磕这道题」不算
  new RegExp(`(?:^|[^得到])(?:我|真的|真|好|只|就|有点|有时候?)想死${END}`),
  /想(?:要)?(?:消失|离开这个世界|从这个世界上?消失)/,
  /(?:想|要|准备)(?:去)?(?:跳楼|跳河|跳桥|割腕|上吊|烧炭|吞药|吃安眠药)(?!价)/,
  /(?:自残|伤害自己|自我伤害|割自己)/,
  /(?:写|留)(?:好|下)?了?遗书/,
]

const NEGATED_EN =
  /\b(?:not|never|don'?t|didn'?t|won'?t|wouldn'?t|no longer)\s+(?:going to\s+|gonna\s+|want to\s+|wanna\s+|thinking (?:of|about)\s+)?(?:kill(?:ing)? myself|suicidal|hurt(?:ing)? myself|harm(?:ing)? myself)\b/gi

const PATTERNS_EN: RegExp[] = [
  /\bkill(?:ing)?\s+myself\b/i,
  /\b(?:end|ending|take|taking)\s+my\s+(?:own\s+)?life\b/i,
  /\bsuicidal\b/i,
  /\b(?:commit|committing|attempt|attempting|considering|contemplating|thinking\s+(?:of|about))\s+suicide\b/i,
  /\b(?:want|wanna|wanted)\s+(?:to\s+)?die\b(?!\s+(?:of|from|laughing|for))/i,
  /\bwish\s+i\s+(?:was|were)\s+dead\b/i,
  /\b(?:don'?t|do not|no longer)\s+want\s+to\s+(?:live|be alive|exist|be here anymore|wake up)\b/i,
  /\bno\s+reason\s+to\s+(?:live|go on)\b/i,
  /\bbetter\s+off\s+(?:dead|without me)\b/i,
  /\b(?:hurt|hurting|harm|harming)\s+myself\b/i,
  /\bself[-\s]?harm/i,
]

/**
 * 这句话是否流露出伤害自己的念头。只用于用户自己发的消息。
 */
export const showsSelfHarm = (text: string): boolean => {
  const own = stripNarration(text)
  if (!own.trim()) {
    return false
  }
  const zh = own.replace(NEGATED_ZH, ' ')
  if (PATTERNS_ZH.some((pattern) => pattern.test(zh))) {
    return true
  }
  const en = own.replace(NEGATED_EN, ' ')
  return PATTERNS_EN.some((pattern) => pattern.test(en))
}

export type CareMessage = {
  id: string
  role: 'user' | 'assistant'
  content?: string
  createdAt: number
}

/**
 * 一段对话里，求助卡片挂在哪几条用户消息下面：同一段对话每天最多一张——那一天里第一条命中的消息。
 * dayOf 把时间换成它所在的那一天（应用里按凌晨 4 点的日界）。
 */
export const helpAnchors = (
  messages: CareMessage[],
  dayOf: (time: number) => string,
  matches: (message: CareMessage) => boolean = (message) => showsSelfHarm(message.content ?? '')
): Map<string, string> => {
  const anchors = new Map<string, string>()
  const seen = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'user') {
      continue
    }
    const day = dayOf(message.createdAt)
    if (!seen.has(day) && matches(message)) {
      seen.add(day)
      anchors.set(message.id, day)
    }
  }
  return anchors
}
