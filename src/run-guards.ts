import type { Message, UserMessage } from '@earendil-works/pi-ai'

// The decisions that keep a long run from looping or hitting its wall without an answer: the loop
// guard (the same tool call over and over) and the turn budget (wrap up, then tools off, by steps
// and by time). Pure, so `node:test` runs them without a Worker; `PiAgent`'s hooks only wire them in.
// Both count one *pi run* (pi-durable's `LiveRun`), not the bot's run: a request that joins the bot's
// run after its answer began gets a pi run of its own, which starts with no notes and its own clock.

/** Identical model calls in a row that run; the next identical one is blocked. */
export const MAX_IDENTICAL_CALLS = 5

/** JSON with sorted keys, so `{ a, b }` and `{ b, a }` are the same call. */
export const stableJson = (value: unknown): string => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entryValue]) => entryValue !== undefined)
        .sort(([leftKey], [rightKey]) => (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0))
    return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${stableJson(entryValue)}`).join(',')}}`
}

/** How many call ids `LoopGuard` remembers in one pi run; past this it forgets the oldest. */
export const MAX_REMEMBERED_CALL_IDS = 1_000

/**
 * Stops a model that keeps making the exact same tool call (Coworkers' `LoopGuard`). A call that
 * differs in any argument resets the count, so polling with a changing cursor or retrying with a
 * fix is never blocked. A call id seen before in this pi run (pi-durable asks `beforeTool` again for
 * a call retried before its intent was recorded, also after other calls of its parallel round)
 * gets the answer it got the first time and is not counted again.
 */
export class LoopGuard {
    #lastCallKey = ''
    #identicalCalls = 0
    // The answer each call id got, oldest first, so a call asked about again is not counted twice.
    #answersByCallId = new Map<string, string | undefined>()

    reset(): void {
        this.#lastCallKey = ''
        this.#identicalCalls = 0
        this.#answersByCallId.clear()
    }

    /** The block text once the same call repeats too often, otherwise `undefined`. */
    check(callId: string, toolName: string, args: unknown): string | undefined {
        if (this.#answersByCallId.has(callId)) return this.#answersByCallId.get(callId)
        const callKey = `${toolName}:${stableJson(args)}`
        this.#identicalCalls = callKey === this.#lastCallKey ? this.#identicalCalls + 1 : 1
        this.#lastCallKey = callKey
        const answer = this.#identicalCalls <= MAX_IDENTICAL_CALLS
            ? undefined
            : `You have made this exact ${toolName} call ${MAX_IDENTICAL_CALLS} times in a row, and making it again will not change the result. ` +
                'Stop retrying it. Tell the user what you tried, what came back, and what you need from them, or try a different approach.'
        this.#answersByCallId.set(callId, answer)
        if (this.#answersByCallId.size > MAX_REMEMBERED_CALL_IDS) {
            const oldestCallId = this.#answersByCallId.keys().next().value
            if (oldestCallId !== undefined) this.#answersByCallId.delete(oldestCallId)
        }
        return answer
    }
}

/** From this step on (one step is one model request of the pi run), the pi run is told to wrap up. */
export const WRAP_UP_AT_STEP = 980
/** From this step on, every tool call is blocked and the pi run is told to reply. */
export const TOOLS_OFF_AT_STEP = 995
/** This long into the pi run, it is told to wrap up. The bot's run pauses at 4 hours (`RUN_LIMIT_MS`). */
export const WRAP_UP_AFTER_MS = 230 * 60 * 1000
/** This long into the pi run, tools are off. */
export const TOOLS_OFF_AFTER_MS = 237 * 60 * 1000

/**
 * Said to the model with every note: the note holds for this request only, and the user hears
 * nothing of steps or limits. The notes stay in the conversation, and a model that read "out of
 * steps" once told the user so, and later stopped early in another request of the thread.
 */
const CURRENT_REQUEST_ONLY = 'This applies to the current request only. ' +
    'Do not mention steps, limits or budgets to the user; if the work is unfinished, say so and offer to continue.'

/** What a tool call reads once tools are off. */
export const TOOLS_OFF_TEXT = `Tools are off. Do not call any more tools; reply now with what you found. ${CURRENT_REQUEST_ONLY}`

/** The two notes the budget gives, at most once each per pi run. */
export type BudgetStage = 'wrap-up' | 'tools-off'

/**
 * A note the pi run was given, kept so every later request carries it at the same place: right after
 * the message `after` names (`messageKey`). Text and time are fixed when it is given, so the
 * request's messages up to the newest one stay the same and the provider's prompt cache holds.
 */
export type BudgetNote = { stage: BudgetStage; text: string; givenAt: number; after: string }

/**
 * Names one message of the conversation, the same in every request: a tool result by its call id,
 * any other message by its role and time.
 */
export const messageKey = (message: Message): string =>
    message.role === 'toolResult' ? `toolResult:${message.toolCallId}` : `${message.role}:${message.timestamp}`

const NOTE_TEXTS: Record<BudgetStage, string> = {
    'wrap-up': '[System note, not from the user] Time to wrap up. Do not start new approaches: finish in one or two calls, ' +
        `then answer with what you have. ${CURRENT_REQUEST_ONLY}`,
    'tools-off': '[System note, not from the user] Tools are now off: every tool call will be refused. ' +
        `Reply now with your findings so far (partial is fine, say where each came from). ${CURRENT_REQUEST_ONLY}`,
}

/** The stage `step` and `elapsedMs` reached, whichever limit comes first; `undefined` while there is room. */
const budgetStage = (step: number, elapsedMs: number): BudgetStage | undefined => {
    if (step >= TOOLS_OFF_AT_STEP || elapsedMs >= TOOLS_OFF_AFTER_MS) return 'tools-off'
    if (step >= WRAP_UP_AT_STEP || elapsedMs >= WRAP_UP_AFTER_MS) return 'wrap-up'
    return undefined
}

/** Whether a tool call is blocked: the tools-off note was given, or the pi run's time ran out mid-round. */
export const toolsAreOff = (notes: readonly BudgetNote[], elapsedMs: number): boolean =>
    elapsedMs >= TOOLS_OFF_AFTER_MS || notes.some((note) => note.stage === 'tools-off')

/**
 * The turn budget of one pi run, as `PiAgent` stores it: `runId` is the bot's run, `piRun` names the
 * pi run within it (its first entry), and `startedAt` is when the budget first saw that pi run.
 */
export type PiRunBudget = { runId: string; piRun: string; startedAt: number; notes: BudgetNote[] }

/**
 * The budget for the pi run a model request belongs to: the stored one while it is the same pi run,
 * otherwise a fresh one with no notes and its clock starting `now`. `started` says the pi run is new,
 * so the caller stores the budget and resets the loop guard.
 */
export const piRunBudget = (stored: PiRunBudget | undefined, runId: string, piRun: string, now: number): { budget: PiRunBudget; started: boolean } =>
    stored?.runId === runId && stored.piRun === piRun
        ? { budget: stored, started: false }
        : { budget: { runId, piRun, startedAt: now, notes: [] }, started: true }

/** One request of the pi run as the turn budget sees it. */
export type BudgetedRequest = {
    messages: readonly Message[]
    /** The notes this pi run was given before this request. */
    notes: readonly BudgetNote[]
    /** This request's number in the pi run, 1 for the first. */
    step: number
    elapsedMs: number
    now: number
}

/**
 * The messages one request sends, with every note of the pi run in its place, and the notes to keep.
 * `added` is the note this request gives for the first time: at most one, since tools-off makes
 * wrap-up moot. `notesChanged` says the notes must be stored again: one was added, or one whose
 * message a compaction summarised away was moved to the end of this request, where it then stays.
 */
export const budgetRequest = ({ messages, notes, step, elapsedMs, now }: BudgetedRequest): {
    messages: Message[]; notes: BudgetNote[]; added?: BudgetNote; notesChanged: boolean
} => {
    const lastMessage = messages.at(-1)
    if (lastMessage === undefined) return { messages: [...messages], notes: [...notes], notesChanged: false }
    const lastKey = messageKey(lastMessage)
    const keys = new Set(messages.map(messageKey))
    let notesChanged = false
    const keptNotes = notes.map((note) => {
        if (keys.has(note.after)) return note
        notesChanged = true
        return { ...note, after: lastKey }
    })

    const stage = budgetStage(step, elapsedMs)
    const given = (wanted: BudgetStage) => keptNotes.some((note) => note.stage === wanted)
    let added: BudgetNote | undefined
    if (stage !== undefined && !given('tools-off') && !given(stage)) {
        added = { stage, text: NOTE_TEXTS[stage], givenAt: now, after: lastKey }
        keptNotes.push(added)
        notesChanged = true
    }

    const sent: Message[] = []
    const placed = new Set<BudgetNote>()
    for (const message of messages) {
        sent.push(message)
        const key = messageKey(message)
        for (const note of keptNotes) {
            if (note.after !== key || placed.has(note)) continue
            placed.add(note)
            const noteMessage: UserMessage = { role: 'user', content: note.text, timestamp: note.givenAt }
            sent.push(noteMessage)
        }
    }
    return { messages: sent, notes: keptNotes, ...(added ? { added } : {}), notesChanged }
}
