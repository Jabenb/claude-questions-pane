import type { Batch, Explanation, FindingInfo, FixReport, Question, Severity, Step, Tone, Witness } from '../types'
import { TEXTS } from './i18n'
import type { Language } from './i18n'

const SEVERITIES: readonly Severity[] = ['high', 'medium', 'low']
const TONES: readonly Tone[] = ['neutral', 'bad', 'good']

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const texts = (value: unknown): string[] => (typeof value === 'string' ? [value] : list(value).map(text)).map(one => one.trim()).filter(one => one !== '')

export const isFindingId = (id: string): boolean => /^R\d+$/.test(id)

export const parseSteps = (raw: unknown): Step[] =>
  list(raw).flatMap(value => {
    const one = record(value)
    const body = text(one.text)

    return body === '' ? [] : [{ at: text(one.at), text: body, tone: TONES.find(known => known === one.tone) ?? 'neutral' }]
  })

export const parseWitnesses = (raw: unknown): Witness[] =>
  list(raw).flatMap(value => {
    const one = record(value)
    const how = text(one.how)

    return how === '' ? [] : [{ who: text(one.who), how, when: text(one.when) }]
  })

/** The buttons a new finding starts with; Claude's replies set the next ones. */
export const startOptions = (language: Language): string[] => {
  const said = TEXTS[language]

  return [said.optPropose, said.optFixOwn, said.optSimpler, said.optExample, said.optDismiss, said.optDefer]
}

/** The language of a finding's buttons: the one its own text is written in, else the mod's. */
export const findingLanguage = (title: string, plain: string, fallback: Language): Language => (/[а-яё]/i.test(`${title} ${plain}`) ? 'ru' : fallback)

/** The mark an answer sets: "not a problem" and "set aside" in any language the mod speaks. */
export const markOf = (answer: string): FindingInfo['mark'] | undefined => {
  const said = Object.values(TEXTS)

  return said.some(one => one.optDismiss === answer) ? 'dismissed' : said.some(one => one.optDefer === answer) ? 'deferred' : undefined
}

export type Report = { errors: string[] } | { errors?: undefined; batch: Batch | null; versions: { id: string; explanation: Explanation }[] }

/**
 * A report as one review batch of findings, numbered on from `lastNo`; an entry with a known `id` is a new explanation of
 * that finding instead. A broken entry refuses the whole report.
 */
export const parseReport = (input: Record<string, unknown>, lastNo: number, known: readonly Question[], language: Language): Report => {
  const errors: string[] = []
  const added: Question[] = []
  const versions: { id: string; explanation: Explanation }[] = []

  list(input.findings).forEach((value, index) => {
    const one = record(value)
    const id = text(one.id)
    const label = id !== '' ? id : `findings[${index}]`
    const plain = text(one.plain)
    const steps = parseSteps(one.steps)
    const own: string[] = []

    if (plain === '') {
      own.push('plain is empty')
    }

    if (id !== '') {
      if (!known.some(question => question.id === id && question.finding !== null)) {
        own.push(`no finding with this id (known: ${known.filter(question => question.finding !== null).map(question => question.id).join(', ') || 'none'})`)
      }

      if (own.length === 0) {
        versions.push({ id, explanation: { plain, steps } })
      }

      errors.push(...own.map(error => `${label}: ${error}`))

      return
    }

    const title = text(one.title)
    const severity = SEVERITIES.find(level => level === one.severity)
    const where = text(one.where)

    if (title === '') {
      own.push('title is empty')
    }

    if (severity === undefined) {
      own.push('severity must be high, medium or low')
    }

    if (where === '') {
      own.push('where is empty: give path/File.php:line')
    }

    if (steps.length < 2) {
      own.push('steps needs at least 2 steps with concrete values')
    } else if (!steps.some(step => step.tone === 'bad')) {
      own.push('no step has tone "bad": mark the step where things go wrong')
    }

    if (own.length === 0 && severity !== undefined) {
      const n = added.length + 1
      added.push({
        id: `R${lastNo + n}`,
        n,
        text: title,
        options: startOptions(findingLanguage(title, plain, language)),
        variants: [],
        draft: '',
        thread: [],
        status: 'open',
        finding: { severity, where, noticedBy: parseWitnesses(one.noticedBy), versions: [{ plain, steps }], report: null, mark: null },
      })
    }

    errors.push(...own.map(error => `${label}: ${error}`))
  })

  if (errors.length === 0 && added.length === 0 && versions.length === 0) {
    errors.push('no findings given: pass findings as [{ title, severity, plain, steps, where, noticedBy }]')
  }

  if (errors.length > 0) {
    return { errors }
  }

  const first = record(list(input.findings)[0])
  const title = text(input.title) || TEXTS[findingLanguage(text(first.title), text(first.plain), language)].defaultReviewTitle(lastNo + 1)

  return { batch: added.length === 0 ? null : { id: `r${lastNo + 1}`, title, kind: 'findings', questions: added }, versions }
}

export const parseFixReport = (input: Record<string, unknown>): FixReport | { error: string } => {
  const check = text(input.check)

  return check === '' ? { error: 'check is empty: say how the change was checked and with what result.' } : { files: texts(input.files), deviations: texts(input.deviations), gaps: texts(input.gaps), check }
}

/** The highest finding number among the batches, so a new review numbers on from it. */
export const lastFindingIn = (batches: readonly Batch[]): number =>
  batches.flatMap(batch => batch.questions).reduce((max, question) => Math.max(max, isFindingId(question.id) ? Number(question.id.slice(1)) : 0), 0)
