/**
 * 「确认是哪一位」这一步的结果：模型根据一次搜索列出的候选，以及据此决定下一步怎么走。
 * 在世的真人不生成角色（隐私与名誉）；历史人物与虚构角色照常继续。
 */

/** fictional 虚构角色；historical 已故的真实人物；living 在世的真人；unknown 模型无法判断 */
export type CandidateKind = 'fictional' | 'historical' | 'living' | 'unknown'

export type Candidate = {
  name: string
  /** 作品名；历史人物为空 */
  work: string
  /** 作品类型：游戏、动画、小说、电视剧… */
  medium: string
  /** 一句话说明是谁 */
  summary: string
  kind: CandidateKind
  /** 原文名字（日文、英文等）；本来就是中文名时为空 */
  originalName: string
}

export const MAX_CANDIDATES = 5

const line = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''

/** 模型给出的类别写法不一（living / real_person / 在世…），归到四类之一 */
const readKind = (value: unknown): CandidateKind => {
  const kind = line(value, 40).toLowerCase()
  if (/living|alive|real|在世|真人|现实/.test(kind)) {
    return 'living'
  }
  if (/histor|deceased|dead|历史|已故/.test(kind)) {
    return 'historical'
  }
  if (/fiction|virtual|character|虚构|角色/.test(kind)) {
    return 'fictional'
  }
  return 'unknown'
}

/** 作品名不带书名号：界面与提示词会自己加 */
const stripTitleMarks = (title: string) => title.replace(/^[《「『"“]+|[》」』"”]+$/g, '').trim()

/** 读出模型列的候选（{"candidates":[…]}）：没有名字的丢掉，同名同作品的只留一个，最多 5 个 */
export const parseCandidates = (fields: Record<string, unknown> | null): Candidate[] => {
  const raw = fields && Array.isArray(fields.candidates) ? fields.candidates : []
  const candidates: Candidate[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const record = item as Record<string, unknown>
    const name = line(record.name, 40)
    const work = stripTitleMarks(line(record.work, 80))
    const key = `${name}\n${work}`.toLowerCase()
    if (!name || seen.has(key)) {
      continue
    }
    seen.add(key)
    const originalName = line(record.originalName, 40)
    candidates.push({
      name,
      work,
      medium: line(record.medium, 40),
      summary: line(record.summary, 120),
      kind: readKind(record.kind),
      originalName: originalName === name ? '' : originalName,
    })
    if (candidates.length >= MAX_CANDIDATES) {
      break
    }
  }
  return candidates
}

/** 这个候选能不能生成角色：在世的真人不能 */
export const isAllowed = (candidate: Pick<Candidate, 'kind'>): boolean =>
  candidate.kind !== 'living'

export type IdentifyOutcome =
  /** 没有找到这样的角色：请用户改走「原创角色」，输入的文字留着 */
  | { type: 'none' }
  /** 找到的都是在世的真人：说明原因，同样可以改走「原创角色」 */
  | { type: 'declined'; candidate: Candidate }
  /** 只有一个明确的结果：直接继续 */
  | { type: 'single'; candidate: Candidate }
  /** 有好几个：让用户选 */
  | { type: 'choose'; candidates: Candidate[] }

/** 根据候选决定下一步。在世的真人从可选项里去掉；去掉之后一个不剩，就婉拒。 */
export const resolveCandidates = (candidates: Candidate[]): IdentifyOutcome => {
  const allowed = candidates.filter(isAllowed)
  if (allowed.length === 0) {
    return candidates.length > 0 ? { type: 'declined', candidate: candidates[0] } : { type: 'none' }
  }
  // 第一个候选是在世的真人时，用户多半就是在找这个人：不把后面沾边的角色当成「明确的结果」自动继续
  if (allowed.length === 1 && isAllowed(candidates[0])) {
    return { type: 'single', candidate: allowed[0] }
  }
  return { type: 'choose', candidates: allowed }
}
