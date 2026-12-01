import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { languageOf, TEXTS } from './i18n'
import type { Language } from './i18n'
import { addVersion, applyReplies, awaitingReply, composeAnswers, findQuestion, normalizedBatch, parseAsk, parseNote, parseReplies, parseVariants, rebuild, replyFooter, replyReminder } from './batch'
import { applyChange, COMPACT_AT, cutForFork, lastMarker, marker, normalizedState, parseJournal, replay, serialize } from './journal'
import type { Change, Entry, PaneState } from './journal'
import { isFindingId, parseFixReport, parseReport } from './findings'
import type { Batch, Question } from '../types'
import { outcomeOf, waitingCount, WEB_MOD, webPage, webState } from './web'

const COMMAND = 'questions'
const ASK = 'mcp__questions__ask'
const REPLY = 'mcp__questions__reply'
const VARIANTS = 'mcp__questions__variants'
const NOTE = 'mcp__questions__note'
const REPORT_FINDINGS = 'mcp__questions__report_findings'
const FIXED = 'mcp__questions__fixed'

const STEPS_SCHEMA = {
  type: 'array',
  description: 'The live example, one moment per step, every concrete value wrapped in {{double braces}}',
  items: {
    type: 'object',
    properties: {
      at: { type: 'string', description: 'Optional short label of when: "14:03", "after the deploy"' },
      text: { type: 'string', description: 'What happens, with the real values involved, each in {{double braces}}' },
      tone: { type: 'string', enum: ['neutral', 'bad', 'good'], description: 'bad: where it goes wrong; good: where it is right again' },
    },
    required: ['text'],
  },
}

const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Only to re-explain an existing finding: its id, e.g. "R4". Then give plain, and steps when the example changes.' },
          title: { type: 'string', description: 'Short name of the problem, up to 8 words' },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          plain: { type: 'string', description: 'One or two sentences without jargon or code names' },
          steps: STEPS_SCHEMA,
          where: { type: 'string', description: 'path/File.php:42' },
          noticedBy: {
            type: 'array',
            description: 'Who sees the damage, one entry per kind of person',
            items: {
              type: 'object',
              properties: { who: { type: 'string' }, how: { type: 'string', description: 'What they see' }, when: { type: 'string' } },
              required: ['who', 'how'],
            },
          },
        },
        required: ['plain'],
      },
    },
  },
  required: ['findings'],
}

const VARIANT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Short name of the variant' },
    flow: { type: 'string', description: 'How it works, in plain words, step by step; no code' },
    pros: { type: 'array', items: { type: 'string' } },
    cons: { type: 'array', items: { type: 'string' } },
    size: { type: 'string', enum: ['S', 'M', 'L'], description: 'Amount of work' },
    places: { type: 'array', items: { type: 'string' }, description: 'Files and modules it touches, by name; no code' },
    recommended: { type: 'boolean', description: 'Your recommendation; at most one, listed first' },
  },
  required: ['title', 'flow'],
}

const batches = atom({ plugin: 'questions', key: 'batches' } as const, [], { shape: 'batches-2' })
/** Only grows: a hidden batch's number is never given again, so its ids in the chat history stay its own. */
const lastBatchNo = atom({ plugin: 'questions', key: 'lastBatchNo' } as const, 0)
/** Ids of folded batches: kept for the files of earlier versions, the page does not fold. */
const collapsed = atom({ plugin: 'questions', key: 'collapsed' } as const, [])
/** Ids of batches and questions hidden on the page only. */
const hidden = atom({ plugin: 'questions', key: 'hidden' } as const, [])
/** Only grows, like `lastBatchNo`: the number of the last finding reported. */
const lastFindingNo = atom({ plugin: 'questions', key: 'lastFindingNo' } as const, 0)

const GUIDE = [
  '# Questions page',
  `When you need the user to decide more than two things (implementation questions, open points of a feature, clarifications), do not write them as a numbered list in chat: call ${ASK} with all of them, each with its options when there are obvious ones, then end your turn with one short line saying the questions are on the questions page in the browser. Keep each question self-contained: it is read alone, next to its own answer field.`,
  `The user's answers arrive as one message where every answer sits under its question, tagged with its id like [1.3]. Reply to every answered id with ${REPLY} before the turn ends, not only the ones you discuss in chat: a question stays unresolved on the page until it gets your reply. resolved: true only when the answer is a final decision; resolved: false when the user leaves the point open or undecided, or when your reply asks the user something back; when that follow-up has obvious answers, pass them as the reply's options (they replace the question's old buttons). In chat, never refer to a question by its bare number: open each point with the question's short title and quote the user's answer, e.g. "**Q3 · Where to keep the lead** — you: «in our DB» → …".`,
  `When the user runs an interview skill such as /grill-me, /grill-with-docs or the grilling skill (one that has you question them one at a time until every decision is made), keep its method but ask in rounds on the questions page. This overrides both "one question at a time" from the skill and the "more than two" threshold above: every round goes through ${ASK}, even a round of one question. A round holds only questions that do not depend on each other's answers: start from the top of the decision tree, and ask a question only once the answers it depends on are in. Before each round, look in the code for what it can answer and do not ask that. Give every question your recommended answer as its first option, marked "(recommended)", with a one-line reason in the question text. Title batches "<topic> — round N". After the answers arrive, reply to each id as usual, then build the next round from what they settled and what they opened. When no open decisions are left, end the interview: write the final brief (every decision with its reason) where the project's instructions keep such documents, or in chat when they say nothing, and do not start the work until the user confirms the brief.`,
  `When a question is a choice between solutions (how to build or fix something, an architecture fork), pass variants instead of options: 2-4 of them, each with a title, the flow in plain words, pros, cons, size (S/M/L) and the places it touches by name, never code; your recommended one first with recommended: true. Their titles become the buttons. The user may press "More variants": then add 1-2 new ones with ${VARIANTS} that differ from those shown, taking the user's reason into account. On "In detail", explain that variant step by step on a concrete example with ${NOTE}, still without code. When the user answers a variants question with a solution of their own, add it as a variant card with ${VARIANTS} (say there if it has a weak spot) and reply with resolved: false asking them to confirm it.`,
  [
    '# Findings tab',
    `When a review, an audit or an investigation leaves you with two or more findings (bugs, risks, regressions, design problems), do not list them in chat: call ${REPORT_FINDINGS} with all of them, most severe first, then end with one short line saying they are on the page. The user reads each finding alone in a card and has not read the code, so a finding is only useful with a live example:`,
    '- `plain`: one or two sentences a person who never opened this code understands. No class, method or table names here, no jargon.',
    '- `steps`: one concrete scenario, 3 to 6 steps. Every step names real values (an id, a time, a field with its value, an amount), each wrapped in double braces: "Hotel {{4471}} gets a webhook at {{14:03}} with {{price = 120 €}}". Mark the step where things go wrong with tone `bad`, and a step where things are right again with `good`.',
    '- `where`: the file and line, as `path/File.php:42`. `noticedBy`: who sees the damage, how and when.',
    "- Write every field in the user's language.",
    `A finding is a question like any other: its answers come in the same kind of message, tagged with its id like [R4], and you reply to each with ${REPLY} as usual; your reply's options become its next buttons. What the starting answers mean:`,
    `- "Suggest solutions" (or "More variants"): change no code; add 2-4 variants with ${VARIANTS} by the finding's id (title, flow in plain words, pros, cons, size, places by name, never code; your recommended one first), then reply resolved: false.`,
    `- A variant's title: the user picks that solution; reply resolved: false with options like "Fix now" / "Not yet". "In detail: «X»": explain that variant step by step on an example with ${NOTE}, no code.`,
    `- "Fix it your way", "Fix now" or the like: fix it now, directly in the files, by the chosen variant (by your recommended one when none was picked; if there are no variants, add yours with ${VARIANTS} first). When done and checked, call ${FIXED} with the files, deviations from the variant, gaps and how it was checked: the card then asks the user "Accepted" or "Rework". "Rework: …" comes with what to change: rework it and call ${FIXED} again. "Accepted": reply resolved: true.`,
    `- "Explain more simply" / "Another example": explain it again through ${REPORT_FINDINGS} with that id and a new plain (and new steps for another example), then reply resolved: false; give no options, and the finding keeps its buttons.`,
    `- "Not a problem" / "Set aside": reply resolved: true and do not raise it again (set aside: until the user brings it back).`,
  ].join('\n'),
].join('\n\n')

/** This session's file, known from `session.start` on; null until then (and under a test that starts no session). */
let journal: { sessionId: string; dir: string; path: string; text: string; seq: number; count: number } | null = null

/** Changes run one at a time: each reads the state the one before it left, and appends after it. */
let queue: Promise<unknown> = Promise.resolve()

const serial = <T,>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work, work)
  queue = run.catch(() => undefined)

  return run
}

/** One load of this module: the hub hands the page's actions to the newest one only. */
const LISTENER = `${Date.now()}-${Math.random().toString(36).slice(2)}`
const PULL_WAIT_MS = 5000
const HUB_RETRY_MS = 15_000

/** The page on the hub: its address once registered, and where the listening stands. */
let web = { url: '', isFirstPull: true, isStale: false, pullingSince: 0, downSince: 0 }

/** Shows the state on the page; with the hub down it does nothing, and the page is registered again once the hub is back. */
const pushWeb = async ($: EngineInterface, state: PaneState): Promise<void> => {
  if (web.url === '') {
    return
  }

  try {
    await $.webhub.push({ mod: WEB_MOD, state: webState(state), badge: waitingCount(state) })
  } catch {
    return
  }
}

const readPane = async ($: EngineInterface): Promise<PaneState> =>
  normalizedState({
    batches: (await read($, batches)).map(normalizedBatch),
    lastBatchNo: await read($, lastBatchNo),
    collapsed: await read($, collapsed),
    hidden: (await read($, hidden)) ?? [],
    lastFindingNo: (await read($, lastFindingNo)) ?? 0,
  })

const writePane = async ($: EngineInterface, state: PaneState): Promise<void> => {
  await update($, batches, () => state.batches)
  await update($, lastBatchNo, () => state.lastBatchNo)
  await update($, collapsed, () => state.collapsed)
  await update($, hidden, () => state.hidden)
  await update($, lastFindingNo, () => state.lastFindingNo)
}

/** Appends the change to the session's file, as one snapshot once the file has grown long; a failed write leaves the pane working from memory. */
const persist = async ($: EngineInterface, change: Change, state: PaneState): Promise<number | null> => {
  if (journal === null) {
    return null
  }

  try {
    const entry = { ...change, seq: journal.seq + 1, ts: await $.clock.now() } as Entry
    const isCompacting = journal.count + 1 >= COMPACT_AT
    const text = isCompacting ? serialize({ op: 'snapshot', state, seq: entry.seq, ts: entry.ts }) : journal.text + serialize(entry)
    await $.fs.write(journal.path, text)
    journal = { ...journal, text, seq: entry.seq, count: isCompacting ? 1 : journal.count + 1 }

    return entry.seq
  } catch {
    return null
  }
}

/** Applies one change to the pane and writes it down; resolves the new state and the marker for the chat ('' with no file). */
const dispatch = ($: EngineInterface, change: Change): Promise<{ state: PaneState; mark: string }> =>
  serial(async () => {
    const state = applyChange(await readPane($), change)
    await writePane($, state)
    const seq = await persist($, change, state)
    await pushWeb($, state)

    return { state, mark: seq === null || journal === null ? '' : marker(journal.sessionId, seq) }
  })

const send = async ($: EngineInterface, language: Language, only?: string, kind?: Batch['kind']): Promise<void> => {
  const list = (await readPane($)).batches
  const text = composeAnswers(list, only, language, kind)

  if (text === '') {
    $.ui.toast(TEXTS[language].nothingToSend, { timeoutMs: 3000 })

    return
  }

  const { state, mark } = await dispatch($, { op: 'sent', ...(only === undefined ? {} : { only }), ...(kind === undefined ? {} : { kind }) })
  const footer = replyFooter(awaitingReply(state.batches), language)
  await $.prompt.submit({ text: `${text}\n\n${mark === '' ? footer : `${footer} ${mark}`}`, asUser: true })
}

/** A tool call on a finding the person closed as "not a problem" is refused. */
const dismissedDeny = (questions: readonly Question[], ids: readonly string[]): { deny: string } | null => {
  const closed = ids.filter(id => questions.find(question => question.id === id)?.finding?.mark === 'dismissed')

  return closed.length === 0
    ? null
    : { deny: `${closed.join(', ')}: closed by the user as "not a problem". Nothing was shown. Do not explain, fix or mark it, and do not raise it again unless the user reopens it.` }
}

const allQuestions = (list: readonly Batch[]): Question[] => list.flatMap(batch => batch.questions)

/** Registers the page on the hub and shows the state there; again after the hub lost it. */
const openWeb = async ($: EngineInterface, language: Language): Promise<void> => {
  try {
    const page = await $.webhub.page({ mod: WEB_MOD, title: TEXTS[language].pageTitle, html: webPage(language), icon: '❓' })
    web = { ...web, url: page.isUp ? page.url : '', downSince: page.isUp ? 0 : Date.now() }
  } catch {
    web = { ...web, url: '', downSince: Date.now() }

    return
  }

  await pushWeb($, await readPane($))
}

/** One round of listening to the page: waits a few seconds for what the person pressed there and applies it. */
const listenWeb = async ($: EngineInterface, language: Language): Promise<void> => {
  const now = Date.now()

  if (web.isStale || (web.pullingSince !== 0 && now - web.pullingSince < PULL_WAIT_MS + 10_000) || (web.downSince !== 0 && now - web.downSince < HUB_RETRY_MS)) {
    return
  }

  web.pullingSince = now

  try {
    const pulled = await $.webhub.pull({ mod: WEB_MOD, listener: LISTENER, isFirst: web.isFirstPull, waitMs: PULL_WAIT_MS })
    web.isStale = pulled.isStale
    web.downSince = pulled.isUp ? 0 : Date.now()

    if (!pulled.isUp || pulled.isStale) {
      return
    }

    web.isFirstPull = false

    if (web.url === '' || pulled.isRegistered === false) {
      await openWeb($, language)
    }

    for (const action of pulled.actions) {
      const outcome = outcomeOf(action.data, (await readPane($)).batches)

      for (const change of outcome.changes) {
        await dispatch($, change)
      }

      if (outcome.send !== null) {
        await send($, language, outcome.send.only, outcome.send.kind)
      }
    }
  } finally {
    web.pullingSince = 0
  }
}

const readText = async ($: EngineInterface, path: string): Promise<string> => {
  try {
    return (await $.fs.exists(path)) ? String(await $.fs.read(path)) : ''
  } catch {
    return ''
  }
}

const configDir = async ($: EngineInterface): Promise<string> => (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${(await $.env.get('HOME')) ?? ''}/.claude`

/** The parent's file a fork's marker names, by its id prefix; the fork's own id never counts. */
const parentText = async ($: EngineInterface, dir: string, prefix: string, ownId: string): Promise<string> => {
  try {
    const found = (await $.fs.list(dir)).find(entry => entry.kind === 'file' && entry.name.startsWith(prefix) && entry.name.endsWith('.jsonl') && !entry.name.startsWith(ownId))

    return found === undefined ? '' : await readText($, `${dir}/${found.name}`)
  } catch {
    return ''
  }
}

/**
 * Opens this session's file and puts the questions in state from the first source that has it: the session's own file
 * (a restart or a resume), the state a running session already holds (an update of the mod), the parent's file cut
 * where a fork's history ends, or the chat history itself (sessions from before the files, or a lost file).
 */
const OLD_DIR = (config: string): string => `${config}/mods-data/questions`

const open = async ($: EngineInterface, language: Language): Promise<void> => {
  const sessionId = await $.session.id()
  /** Not the folder of 0.7 and earlier: those versions do not read this one's changes, so going back to them keeps working. */
  const dir = `${await configDir($)}/mods-data/questions-v2`
  const path = `${dir}/${sessionId}.jsonl`
  const own = await readText($, path)
  const entries = parseJournal(own)
  const kept = replay(entries)

  if (own !== '' && kept.batches.length > 0) {
    journal = { sessionId, dir, path, text: own, seq: entries.at(-1)?.seq ?? 0, count: entries.length }
    await writePane($, kept)

    return
  }

  /** A file of its own with nothing in it (0.8.0 could leave one) is started over: the sources below may still hold the questions. */
  journal = { sessionId, dir, path, text: '', seq: 0, count: 0 }
  /** The file 0.7 and earlier kept for this session: read, never written, so going back to them keeps working. */
  const before = replay(parseJournal(await readText($, `${OLD_DIR(await configDir($))}/${sessionId}.jsonl`)))

  if (before.batches.length > 0) {
    await dispatch($, { op: 'snapshot', state: { ...before, lastBatchNo: Math.max(before.lastBatchNo, kept.lastBatchNo) } })

    return
  }

  const live = await readPane($)

  if (live.batches.length > 0) {
    await dispatch($, { op: 'snapshot', state: live })

    return
  }

  const messages = await $.session.messages()
  const seen = lastMarker(JSON.stringify(messages))

  if (seen !== null && !sessionId.startsWith(seen.sessionId)) {
    const parent = (await parentText($, dir, seen.sessionId, sessionId)) || (await parentText($, OLD_DIR(await configDir($)), seen.sessionId, sessionId))
    const cut = cutForFork(parseJournal(parent), seen.seq, await $.clock.now())

    if (cut !== null) {
      await dispatch($, { op: 'snapshot', state: replay(cut), from: seen })

      return
    }
  }

  const told = rebuild(messages, language)

  if (told.batches.length > 0) {
    await dispatch($, { op: 'snapshot', state: { ...told, collapsed: [], hidden: [] } })
  }
}

const DAY = 24 * 60 * 60 * 1000

/**
 * Once a day: deletes the files of sessions whose chat Claude Code has already removed (it keeps them
 * `cleanupPeriodDays`, 30 by default) and that were not touched for 30 days. Nothing is deleted when the chats cannot be listed.
 */
const sweep = async ($: EngineInterface): Promise<void> => {
  try {
    const now = await $.clock.now()

    if (journal === null || now - Number((await $.store.get('lastSweep')) ?? 0) < DAY) {
      return
    }

    await $.store.set('lastSweep', now)
    const listed = await $.process.run(['find', `${await configDir($)}/projects`, '-maxdepth', '2', '-name', '*.jsonl'])
    const chats = new Set(listed.stdout.split('\n').map(line => line.trim().split('/').at(-1)?.replace(/\.jsonl$/, '') ?? '').filter(id => id !== ''))

    if (listed.exitCode !== 0 || chats.size === 0) {
      return
    }

    const stale = (await $.fs.list(journal.dir))
      .filter(entry => entry.kind === 'file' && entry.name.endsWith('.jsonl'))
      .filter(entry => !chats.has(entry.name.replace(/\.jsonl$/, '')) && now - entry.mtimeMs > 30 * DAY)

    if (stale.length > 0) {
      await $.process.run(['rm', '-f', ...stale.map(entry => `${journal!.dir}/${entry.name}`)])
    }
  } catch {
    return
  }
}

export const register: Register = (on, options) => {
  const language = languageOf(options.language)
  journal = null
  web = { url: '', isFirstPull: true, isStale: false, pullingSince: 0, downSince: 0 }
  const texts = TEXTS[language]

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: COMMAND, description: 'Show the address of the questions page' })
    await $.tool.register({
      name: 'ask',
      description: 'Show a batch of questions for the user on the questions page in the browser, each with its own answer field. Use instead of a numbered list in chat whenever you have more than two questions.',
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'What the batch is about, e.g. "Checkout redesign"' },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: { type: 'string', description: 'The question, self-contained' },
                options: { type: 'array', items: { type: 'string' }, description: 'Ready answers the user can pick' },
                variants: {
                  type: 'array',
                  items: VARIANT_SCHEMA,
                  description: 'Instead of options, for a choice between solutions: 2-4 variants described without code, your recommended one first; their titles become the buttons',
                },
              },
              required: ['text'],
            },
          },
        },
        required: ['questions'],
      },
    })
    await $.tool.register({
      name: 'reply',
      description: 'Attach your reply under answered questions on the questions page, by question id like "1.3". Every answered id needs one entry: a question without your reply never shows as resolved.',
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          replies: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                text: { type: 'string', description: 'Your reply to the answer, short' },
                resolved: { type: 'boolean', description: 'true (default) only when the answer is a final decision; false when the user leaves the point open or undecided, or when your reply asks the user something back' },
                options: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'With resolved: false, ready answers to your follow-up; they replace the question\'s buttons (none given: a question loses its old ones, a finding or a variants question keeps them)',
                },
              },
              required: ['id', 'text'],
            },
          },
        },
        required: ['replies'],
      },
    })

    await $.tool.register({
      name: 'variants',
      description: 'Add variants to a question on the questions page, by its id like "1.3": when the user asks for more variants, or to turn the user\'s own answer into a variant card. Titles already on the card are skipped.',
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' }, variants: { type: 'array', items: VARIANT_SCHEMA } },
        required: ['id', 'variants'],
      },
    })
    await $.tool.register({
      name: 'note',
      description: 'Put your note under a question on the questions page, by its id like "1.3", without changing its status or buttons: a variant explained step by step when the user asks "In detail", or doubts about a variant.',
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' }, text: { type: 'string', description: 'In plain words, no code' } },
        required: ['id', 'text'],
      },
    })

    await $.tool.register({
      name: 'report_findings',
      description: 'Show review findings on the Findings tab of the questions page, each explained on a live step-by-step example. Use instead of listing findings in chat whenever you have two or more. With `id` (like "R4") an entry adds a new explanation to that finding instead of creating one.',
      isDeferred: false,
      inputSchema: REPORT_SCHEMA,
    })
    await $.tool.register({
      name: 'fixed',
      description: 'Report that you changed the code for a finding of the Findings tab, by its id like "R4", after it is done and checked: the files changed, where it departs from the chosen variant, what is left uncovered, how it was checked. No diff.',
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          files: { type: 'array', items: { type: 'string' }, description: 'Files changed, by path' },
          deviations: { type: 'array', items: { type: 'string' }, description: 'Where the change departs from the chosen variant; [] when nowhere' },
          gaps: { type: 'array', items: { type: 'string' }, description: 'What is left uncovered; [] when nothing' },
          check: { type: 'string', description: 'How it was checked, with the result: "npm test: 12 of 12 pass"' },
        },
        required: ['id', 'files', 'check'],
      },
    })

    await open($, language)
    await sweep($)

    await openWeb($, language)
    $.clock.every(1000, () => void listenWeb($, language).catch(() => undefined))

    return result
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)

    return { sections: [...composed.sections, { id: 'questions:guide', text: GUIDE, scope: 'session' }] }
  })

  /** Rides on every later prompt while answers wait; the page's own send says it in its text (see `replyFooter`). */
  on('prompt.submit', async ($, e, next) => {
    const ids = e.command === undefined ? awaitingReply(await read($, batches)) : []

    return next(ids.length === 0 ? e : { ...e, context: [...(e.context ?? []), replyReminder(ids)] })
  })

  on('command.run', { command: COMMAND }, async $ => {
    if (web.url === '') {
      await openWeb($, language)
    }

    return { text: web.url === '' ? texts.hubDown : texts.pageAt(web.url) }
  })

  on('tool.call', { tool: ASK }, async ($, e) => {
    const list = await read($, batches)
    const batchNo = list.reduce((max, batch) => Math.max(max, Number(batch.id) || 0), await read($, lastBatchNo)) + 1
    const batch = parseAsk(e as unknown as Record<string, unknown>, batchNo, language)

    if (batch === null) {
      return { deny: 'No questions given: pass questions as [{ text, options? }].' }
    }

    const { mark } = await dispatch($, { op: 'ask', batch })
    const where = web.url === '' ? 'on the questions page' : `on the questions page (${web.url})`
    const shown = `${batch.questions.length} questions are shown ${where} (ids ${batch.questions.map(q => q.id).join(', ')}). End your turn now and wait: the answers arrive as one message.`

    return { result: mark === '' ? shown : `${shown} ${mark}` }
  })

  on('tool.call', { tool: /^mcp__questions__variants$/ }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const id = typeof input.id === 'string' ? input.id.trim() : ''

    const refused = dismissedDeny(allQuestions((await readPane($)).batches), [id])

    if (refused !== null) {
      return refused
    }

    const question = findQuestion((await readPane($)).batches, id)

    if (question === undefined) {
      return { deny: `No question with id ${id || '(none given)'} on the page.` }
    }

    const variants = parseVariants(input.variants, question.variants)

    if (variants.length === 0) {
      return { deny: 'No new variants: each needs a title and a flow, and a title not already on the card.' }
    }

    const { mark } = await dispatch($, { op: 'variants', id, variants })
    const shown = `${variants.length} variants added to ${id} on the page. End your turn now and wait for the user's answer.`

    return { result: mark === '' ? shown : `${shown} ${mark}` }
  })

  on('tool.call', { tool: /^mcp__questions__note$/ }, async ($, e) => {
    const note = parseNote(e as unknown as Record<string, unknown>)

    if (note === null || findQuestion((await readPane($)).batches, note.id) === undefined) {
      return { deny: 'Give the id of a question on the page and the text of the note.' }
    }

    const { mark } = await dispatch($, { op: 'note', id: note.id, text: note.text })
    const shown = `Note shown under ${note.id}. End your turn now and wait for the user's answer.`

    return { result: mark === '' ? shown : `${shown} ${mark}` }
  })

  on('tool.call', { tool: /^mcp__questions__report_findings$/ }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const state = await readPane($)
    const known = allQuestions(state.batches)
    const reexplained = (Array.isArray(input.findings) ? input.findings : []).map(one => String((one as { id?: unknown } | null)?.id ?? '').trim()).filter(id => id !== '')
    const refused = dismissedDeny(known, reexplained)

    if (refused !== null) {
      return refused
    }

    const parsed = parseReport(input, state.lastFindingNo, known, language)

    if (parsed.errors !== undefined) {
      return { deny: `${REPORT_FINDINGS} refused, nothing was shown. Fix these and call it again:\n- ${parsed.errors.join('\n- ')}` }
    }

    let mark = ''

    for (const version of parsed.versions) {
      mark = (await dispatch($, { op: 'version', id: version.id, explanation: version.explanation })).mark
    }

    if (parsed.batch !== null) {
      mark = (await dispatch($, { op: 'ask', batch: parsed.batch })).mark
    }

    const where = web.url === '' ? 'on the Findings tab of the questions page' : `on the Findings tab of the questions page (${web.url})`
    const shown = [
      ...(parsed.batch === null ? [] : [`${parsed.batch.questions.length} findings are shown ${where} (ids ${parsed.batch.questions.map(question => question.id).join(', ')})`]),
      ...(parsed.versions.length > 0 ? [`a new explanation is shown for ${parsed.versions.map(version => version.id).join(', ')}`] : []),
    ].join('; ')
    const result = `${shown}. Do not repeat them in chat: end with one short line saying they are on the page, and wait for the user's answers.`

    return { result: mark === '' ? result : `${result} ${mark}` }
  })

  on('tool.call', { tool: /^mcp__questions__fixed$/ }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const id = typeof input.id === 'string' ? input.id.trim() : ''
    const known = allQuestions((await readPane($)).batches)

    if (!known.some(question => question.id === id && question.finding !== null)) {
      return { deny: `No finding with id "${id || '(none given)'}" on the Findings tab.` }
    }

    const refused = dismissedDeny(known, [id])

    if (refused !== null) {
      return refused
    }

    const report = parseFixReport(input)

    if ('error' in report) {
      return { deny: report.error }
    }

    const { mark } = await dispatch($, { op: 'fixed', id, report, options: [texts.optAccept, texts.optRedo] })
    const result = `${id} is shown as fixed on the Findings tab, with your report; the user answers "Accepted" or "Rework" with the next answers. Do not reply to ${id} now.`

    return { result: mark === '' ? result : `${result} ${mark}` }
  })

  on('tool.call', { tool: REPLY }, async ($, e) => {
    const replies = parseReplies(e as unknown as Record<string, unknown>)
    const { unknown } = applyReplies(await read($, batches), replies)
    const { state, mark } = await dispatch($, { op: 'reply', replies })
    const waiting = awaitingReply(state.batches)
    const shown = unknown.length === 0 ? `${replies.length} replies shown on the page.` : `Shown; no question with ids ${unknown.join(', ')}.`
    const result = waiting.length === 0 ? shown : `${shown} Still without your reply: ${waiting.join(', ')} — reply to each of them too.`

    return { result: mark === '' ? result : `${result} ${mark}` }
  })
}
