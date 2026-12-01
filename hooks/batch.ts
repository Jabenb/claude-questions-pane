import type { Batch, Explanation, FixReport, Question, Variant } from '../types'
import { findingLanguage, markOf, parseReport, parseFixReport, startOptions } from './findings'
import { ANSWERS_HEADERS, TEXTS } from './i18n'
import type { Language } from './i18n'

export type Reply = { id: string; text: string; isResolved: boolean; options: string[] }

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string' && one.trim() !== '').map(one => one.trim()) : []

const SIZES = ['S', 'M', 'L'] as const

const line = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** One variant from a tool input; null without a title. */
export const parseVariant = (raw: unknown): Variant | null => {
  const item = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const title = line(item.title)

  if (title === '') {
    return null
  }

  const size = line(item.size).toUpperCase()

  return {
    title,
    flow: line(item.flow),
    pros: texts(item.pros),
    cons: texts(item.cons),
    size: (SIZES as readonly string[]).includes(size) ? (size as Variant['size']) : '',
    places: texts(item.places),
    isRecommended: item.recommended === true,
  }
}

/** Variants with distinct titles, none repeating one already there. */
export const parseVariants = (value: unknown, already: readonly Variant[] = []): Variant[] => {
  const seen = new Set(already.map(variant => variant.title.toLowerCase()))
  const found: Variant[] = []

  for (const raw of Array.isArray(value) ? value : []) {
    const variant = parseVariant(raw)

    if (variant !== null && !seen.has(variant.title.toLowerCase())) {
      seen.add(variant.title.toLowerCase())
      found.push(variant)
    }
  }

  return found
}

/** A question as held, its newer fields filled in when it comes from an earlier version's state. */
export const normalized = (question: Question): Question => {
  const finding = question.finding ?? null
  /** A finding left without buttons by an earlier version gets its starting ones back. */
  const isBare = finding !== null && question.status === 'open' && question.options.length === 0

  return {
    ...question,
    variants: Array.isArray(question.variants) ? question.variants : [],
    finding,
    options: isBare ? startOptions(findingLanguage(question.text, finding.versions[0]?.plain ?? '', 'en')) : question.options,
  }
}

export const normalizedBatch = (batch: Batch): Batch => ({ ...batch, kind: batch.kind === 'findings' ? 'findings' : 'questions', questions: batch.questions.map(normalized) })

/** A batch from the `ask` tool input; null when it holds no question. */
export const parseAsk = (input: Record<string, unknown>, batchNo: number, language: Language = 'en'): Batch | null => {
  const raw = Array.isArray(input.questions) ? input.questions : []
  const questions: Question[] = []

  for (const item of raw) {
    const text = typeof item === 'string' ? item : typeof item?.text === 'string' ? item.text : ''

    if (text.trim() === '') {
      continue
    }

    const n = questions.length + 1
    const variants = parseVariants(item?.variants)
    const options = variants.length > 0 ? variants.map(variant => variant.title) : texts(item?.options)
    questions.push({ id: `${batchNo}.${n}`, n, text: text.trim(), options, variants, draft: '', thread: [], status: 'open', finding: null })
  }

  if (questions.length === 0) {
    return null
  }

  const title = typeof input.title === 'string' && input.title.trim() !== '' ? input.title.trim() : TEXTS[language].defaultBatchTitle(batchNo)

  return { id: String(batchNo), title, kind: 'questions', questions }
}

export const parseReplies = (input: Record<string, unknown>): Reply[] =>
  (Array.isArray(input.replies) ? input.replies : [])
    .filter(item => typeof item?.id === 'string' && typeof item?.text === 'string' && item.text.trim() !== '')
    .map(item => ({ id: String(item.id).trim(), text: String(item.text).trim(), isResolved: item.resolved !== false, options: texts(item.options) }))

/** Claude's replies go under their questions; an unresolved one is open again for the next answer, with the options of Claude's follow-up in place of the old ones. */
export const applyReplies = (batches: Batch[], replies: Reply[]): { batches: Batch[]; unknown: string[] } => {
  const byId = new Map(replies.map(reply => [reply.id, reply]))
  const seen = new Set<string>()
  const next = batches.map(batch => ({
    ...batch,
    questions: batch.questions.map(question => {
      const reply = byId.get(question.id)

      if (reply === undefined) {
        return question
      }

      seen.add(question.id)

      return {
        ...question,
        thread: [...question.thread, { from: 'claude' as const, text: reply.text }],
        status: reply.isResolved ? ('resolved' as const) : ('open' as const),
        options: reply.isResolved ? question.options : (reply.options ?? []).length > 0 ? reply.options : question.variants.length > 0 || question.finding !== null ? question.options : [],
      }
    }),
  }))

  return { batches: next, unknown: replies.map(reply => reply.id).filter(id => !seen.has(id)) }
}

/** Ids the user answered that still have no reply from Claude. */
export const awaitingReply = (batches: Batch[]): string[] =>
  batches.flatMap(batch => batch.questions).filter(question => question.status === 'sent').map(question => question.id)

export const replyReminder = (ids: string[]): string =>
  `Questions page: the user answered ${ids.join(', ')} and each still waits for your reply. Before this turn ends, call mcp__questions__reply with one entry for EVERY one of these ids, not only the ones you discuss in chat. resolved: true only when the answer is a final decision; resolved: false when the user leaves the point open or undecided ("still open", "later", a question back) or when your reply asks the user something back; then give options for your follow-up when it has obvious answers.`

/** Closes the pane's own message: a plugin's own submit skips its `prompt.submit` hook, so the reminder is said in the text. */
export const replyFooter = (ids: string[], language: Language = 'en'): string => TEXTS[language].replyFooter(ids.join(', '))

export const pending = (batches: Batch[]): Question[] =>
  batches.flatMap(batch => batch.questions).filter(question => question.status === 'open' && question.draft.trim() !== '')

/** The message the pane sends: every answer under the question it answers; `kind` keeps it to one tab. */
export const composeAnswers = (batches: Batch[], only?: string, language: Language = 'en', kind?: Batch['kind']): string => {
  const parts: string[] = []

  for (const batch of batches.filter(one => (only === undefined || one.id === only) && (kind === undefined || one.kind === kind))) {
    const answered = batch.questions.filter(question => question.status === 'open' && question.draft.trim() !== '')

    if (answered.length === 0) {
      continue
    }

    parts.push(`${batch.kind === 'findings' ? TEXTS[language].findingsAnswersHeader : TEXTS[language].answersHeader}${batch.title}»:`)

    for (const question of answered) {
      parts.push(`**[${question.id}] Q${question.n}. ${question.text}**\n→ ${question.draft.trim()}`)
    }
  }

  return parts.join('\n\n')
}

/** An answer leaves the draft for the thread; "not a problem" or "set aside" marks a finding so. */
const answered = (question: Question, text: string): Question => {
  const mark = question.finding === null ? undefined : markOf(text)

  return {
    ...question,
    thread: [...question.thread, { from: 'user' as const, text }],
    draft: '',
    status: 'sent' as const,
    finding: question.finding === null || mark === undefined ? question.finding : { ...question.finding, mark },
  }
}

/** Answers leave the drafts for the thread and wait for Claude's reply; `only` and `kind` keep the other batches' drafts as they are. */
export const markSent = (batches: Batch[], only?: string, kind?: Batch['kind']): Batch[] =>
  batches.map(batch =>
    (only !== undefined && batch.id !== only) || (kind !== undefined && batch.kind !== kind)
      ? batch
      : {
          ...batch,
          questions: batch.questions.map(question =>
            question.status === 'open' && question.draft.trim() !== '' ? answered(question, question.draft.trim()) : question,
          ),
        },
  )

/** The user closes a discussed question by hand, an accidental reopen included; a typed draft is dropped. */
export const resolveByHand = (batches: Batch[], id: string): Batch[] =>
  batches.map(batch => ({
    ...batch,
    questions: batch.questions.map(question => (question.id === id && question.status === 'open' ? { ...question, draft: '', status: 'resolved' as const } : question)),
  }))

/** A resolved question takes a new answer again; its thread stays. A finding set aside or closed as not a problem is back in work. */
export const reopen = (batches: Batch[], id: string): Batch[] =>
  batches.map(batch => ({
    ...batch,
    questions: batch.questions.map(question =>
      question.id === id && question.status === 'resolved'
        ? {
            ...question,
            status: 'open' as const,
            finding: question.finding !== null && question.finding.mark !== 'fixed' ? { ...question.finding, mark: null } : question.finding,
          }
        : question,
    ),
  }))

const changed = (batches: Batch[], id: string, change: (question: Question) => Question): Batch[] =>
  batches.map(batch => ({ ...batch, questions: batch.questions.map(question => (question.id === id ? change(question) : question)) }))

/** Claude's new variants join the question's own, its buttons with them; the wait for them ends. */
/** The language a card is written in, for the words the mod puts in its thread. */
const languageOf = (question: Question): Language => findingLanguage(question.text, question.finding?.versions[0]?.plain ?? '', 'en')

/**
 * Claude did what an answer asked (new variants, a new explanation, a note) without replying to it: that counts as its
 * reply, so the card stops waiting; `said` goes in its thread unless Claude's own note does.
 */
const answeredBack = (question: Question, said: string): Question =>
  question.status !== 'sent' ? question : { ...question, status: 'open', thread: said === '' ? question.thread : [...question.thread, { from: 'claude' as const, text: said }] }

export const addVariants = (batches: Batch[], id: string, variants: Variant[]): Batch[] =>
  changed(batches, id, question => {
    const seen = new Set(question.variants.map(variant => variant.title.toLowerCase()))
    const fresh = variants.filter(variant => !seen.has(variant.title.toLowerCase()) && seen.add(variant.title.toLowerCase()))
    const all = [...question.variants, ...fresh]

    return answeredBack({ ...question, variants: all, options: all.map(variant => variant.title) }, TEXTS[languageOf(question)].variantsAdded(fresh.map(variant => `«${variant.title}»`).join(', ')))
  })

/** Claude's note under a question (a variant explained, doubts about the person's own one); a card waiting for Claude takes it as the reply. */
export const addNote = (batches: Batch[], id: string, text: string): Batch[] =>
  changed(batches, id, question => answeredBack({ ...question, thread: [...question.thread, { from: 'claude' as const, text }] }, ''))

/** A finding explained again: a new version of its explanation; a card waiting for Claude takes it as the reply. */
export const addVersion = (batches: Batch[], id: string, explanation: Explanation): Batch[] =>
  changed(batches, id, question =>
    question.finding === null
      ? question
      : answeredBack({ ...question, finding: { ...question.finding, versions: [...question.finding.versions, explanation] } }, TEXTS[languageOf(question)].explainedAgain(question.finding.versions.length + 1)),
  )

/**
 * Claude changed the code for a finding: its report shows on the card, the finding is marked fixed and asks the person
 * back whether it is accepted.
 */
export const setReport = (batches: Batch[], id: string, report: FixReport, options: string[]): Batch[] =>
  changed(batches, id, question =>
    question.finding === null
      ? question
      : { ...question, finding: { ...question.finding, report, mark: 'fixed' }, status: 'open', options, thread: [...question.thread, { from: 'claude' as const, text: report.check }] },
  )

export type Note = { id: string; text: string }

export const parseNote = (input: Record<string, unknown>): Note | null => {
  const id = line(input.id)
  const text = line(input.text)

  return id === '' || text === '' ? null : { id, text }
}

export const findQuestion = (batches: readonly Batch[], id: string): Question | undefined =>
  batches.flatMap(batch => batch.questions).find(question => question.id === id)

export const setDraft = (batches: Batch[], id: string, draft: string): Batch[] =>
  batches.map(batch => ({
    ...batch,
    questions: batch.questions.map(question => (question.id === id ? { ...question, draft } : question)),
  }))

export const dropResolved = (batches: Batch[]): Batch[] =>
  batches.filter(batch => batch.questions.some(question => question.status !== 'resolved'))

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const NEXT_ANSWER = new RegExp(
  `\\*\\*\\[(\\d+\\.\\d+|R\\d+)\\][^\\n]*\\*\\*\\n→ ([\\s\\S]*?)(?=\\n\\n\\*\\*\\[|${ANSWERS_HEADERS.map(header => `\\n\\n${escaped(header)}`).join('|')}|\\n\\n_Claude:|$)`,
  'g',
)

/** The answers of a pane message by id; an answer runs to the next question, the next batch, the reply footer or the end. */
export const parseAnswers = (text: string): Map<string, string> => {
  const found = new Map<string, string>()
  for (const match of text.matchAll(NEXT_ANSWER)) {
    found.set(match[1]!, match[2]!.trim())
  }

  return found
}

export type TranscriptToolUse = { tool: string; input: Record<string, unknown>; text?: string; result?: unknown; isError?: true }
export type TranscriptMessage = { role: 'user' | 'assistant'; text: string; toolUses: readonly TranscriptToolUse[] }

/** The pane as the transcript tells it: asks, the answers sent from the pane and the replies, in order. */
export const rebuild = (messages: readonly TranscriptMessage[], language: Language = 'en'): { batches: Batch[]; lastBatchNo: number; lastFindingNo: number } => {
  let batches: Batch[] = []
  let lastBatchNo = 0
  let lastFindingNo = 0

  for (const message of messages) {
    if (message.role === 'user' && ANSWERS_HEADERS.some(header => message.text.startsWith(header))) {
      const answers = parseAnswers(message.text)
      batches = batches.map(batch => ({
        ...batch,
        questions: batch.questions.map(question => (answers.has(question.id) ? answered(question, answers.get(question.id)!) : question)),
      }))
    }

    for (const use of message.toolUses) {
      if (use.isError === true) {
        continue
      }

      if (use.tool === 'mcp__questions__ask') {
        const shown = /ids (\d+)\./.exec(use.text ?? (typeof use.result === 'string' ? use.result : ''))
        const batch = parseAsk(use.input, shown === null ? lastBatchNo + 1 : Number(shown[1]))

        if (batch !== null) {
          batches = [...batches.filter(one => one.id !== batch.id), batch]
          lastBatchNo = Math.max(lastBatchNo, Number(batch.id))
        }
      }

      if (use.tool === 'mcp__questions__reply') {
        batches = applyReplies(batches, parseReplies(use.input)).batches
      }

      if (use.tool === 'mcp__questions__variants' && typeof use.input.id === 'string') {
        batches = addVariants(batches, use.input.id.trim(), parseVariants(use.input.variants))
      }

      if (use.tool === 'mcp__questions__report_findings') {
        const report = parseReport(use.input, lastFindingNo, batches.flatMap(batch => batch.questions), language)

        if (report.errors === undefined) {
          batches = report.versions.reduce((acc, version) => addVersion(acc, version.id, version.explanation), report.batch === null ? batches : [...batches, report.batch])
          lastFindingNo += report.batch?.questions.length ?? 0
        }
      }

      if (use.tool === 'mcp__questions__fixed' && typeof use.input.id === 'string') {
        const report = parseFixReport(use.input)
        batches = 'error' in report ? batches : setReport(batches, use.input.id.trim(), report, [TEXTS[language].optAccept, TEXTS[language].optRedo])
      }

      if (use.tool === 'mcp__questions__note') {
        const note = parseNote(use.input)
        batches = note === null ? batches : addNote(batches, note.id, note.text)
      }
    }
  }

  return { batches, lastBatchNo, lastFindingNo }
}
