export type Entry = { from: 'user' | 'claude'; text: string }

/** One possible solution, described without code; the person picks one. */
export type Variant = {
  title: string
  flow: string
  pros: string[]
  cons: string[]
  size: 'S' | 'M' | 'L' | ''
  places: string[]
  isRecommended: boolean
}

export type Severity = 'high' | 'medium' | 'low'
export type Tone = 'neutral' | 'bad' | 'good'
/** One moment of a live example; `{{…}}` in the text marks a concrete value. */
export type Step = { at: string; text: string; tone: Tone }
/** Who sees the damage, how, and when. */
export type Witness = { who: string; how: string; when: string }
/** One way the finding was explained; one without steps shows those of the one before. */
export type Explanation = { plain: string; steps: Step[] }
/** What Claude says after changing the code for a finding: no diff, the files by name. */
export type FixReport = { files: string[]; deviations: string[]; gaps: string[]; check: string }

/** What makes a question a review finding: the problem explained on a live example, and how it stands. */
export type FindingInfo = {
  severity: Severity
  where: string
  noticedBy: Witness[]
  versions: Explanation[]
  report: FixReport | null
  /** fixed: Claude reported a change; dismissed: "not a problem"; deferred: set aside. */
  mark: 'fixed' | 'dismissed' | 'deferred' | null
}

export type Question = {
  id: string
  n: number
  text: string
  options: string[]
  /** Full variants; picking one puts its title in the answer. */
  variants: Variant[]
  draft: string
  thread: Entry[]
  status: 'open' | 'sent' | 'resolved'
  /** Set on a review finding, whose `text` is its title. */
  finding: FindingInfo | null
}

/** `kind`: a round of questions, or a review whose questions are findings. */
export type Batch = { id: string; title: string; kind: 'questions' | 'findings'; questions: Question[] }

declare module 'claude-code' {
  interface PluginState {
    questions: { batches: Shaped<Batch[]>; lastBatchNo: number; collapsed: string[]; hidden: string[]; lastFindingNo: number }
  }
}
