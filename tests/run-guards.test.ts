import type { Message } from '@earendil-works/pi-ai'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
    budgetRequest,
    LoopGuard,
    MAX_IDENTICAL_CALLS,
    MAX_REMEMBERED_CALL_IDS,
    piRunBudget,
    stableJson,
    TOOLS_OFF_AFTER_MS,
    TOOLS_OFF_AT_STEP,
    TOOLS_OFF_TEXT,
    toolsAreOff,
    WRAP_UP_AFTER_MS,
    WRAP_UP_AT_STEP,
    type BudgetNote,
    type PiRunBudget,
} from '../src/run-guards.ts'

// Checks of the run guards (src/run-guards.ts): the loop guard, and the turn budget's notes by step
// and by time. `expect` maps the few matchers these checks use onto `node:assert`.
const expect = (actual: unknown) => ({
    toBe: (expected: unknown) => assert.equal(actual, expected),
    toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
    toBeUndefined: () => assert.equal(actual, undefined),
    toBeDefined: () => assert.notEqual(actual, undefined),
    toHaveLength: (length: number) => assert.equal((actual as { length: number }).length, length),
    toContain: (part: unknown) => assert.ok((actual as string | unknown[]).includes(part as never), `expected ${JSON.stringify(actual)} to contain ${JSON.stringify(part)}`),
    toMatch: (pattern: RegExp) => assert.match(actual as string, pattern),
    not: {
        toContain: (part: unknown) => assert.ok(!(actual as string | unknown[]).includes(part as never), `expected ${JSON.stringify(actual)} not to contain ${JSON.stringify(part)}`),
    },
})

const userMessage = (text: string, timestamp: number): Message => ({ role: 'user', content: text, timestamp })
const toolResult = (toolCallId: string, timestamp: number): Message => ({
    role: 'toolResult', toolCallId, toolName: 'read', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp,
})
const MINUTE_MS = 60_000

describe('stableJson', () => {
    it('writes the same text for the same object in any key order', () => {
        expect(stableJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: 'z' } })).toBe(stableJson({ a: { c: 'z', d: [1, { x: 1, y: 2 }] }, b: 1 }))
    })

    it('leaves out undefined fields, as JSON.stringify does', () => {
        expect(stableJson({ a: 1, b: undefined })).toBe('{"a":1}')
    })
})

describe('LoopGuard', () => {
    it('blocks the sixth identical call in a row, and every one after it', () => {
        const guard = new LoopGuard()
        const answers = Array.from({ length: MAX_IDENTICAL_CALLS + 2 }, (_, index) => guard.check(`call-${index}`, 'read', { path: '/repo/a.ts' }))
        expect(answers.slice(0, MAX_IDENTICAL_CALLS)).toEqual(Array(MAX_IDENTICAL_CALLS).fill(undefined))
        expect(answers[MAX_IDENTICAL_CALLS]).toContain('Stop retrying')
        expect(answers[MAX_IDENTICAL_CALLS + 1]).toContain('Stop retrying')
    })

    it('counts arguments in another key order as the same call', () => {
        const guard = new LoopGuard()
        for (let index = 0; index < MAX_IDENTICAL_CALLS; index++) {
            guard.check(`call-${index}`, 'grep', index % 2 === 0 ? { pattern: 'x', path: '/repo' } : { path: '/repo', pattern: 'x' })
        }
        expect(guard.check('call-last', 'grep', { pattern: 'x', path: '/repo' })).toBeDefined()
    })

    it('starts the count again after a call with a changed argument', () => {
        const guard = new LoopGuard()
        for (let index = 0; index < MAX_IDENTICAL_CALLS; index++) guard.check(`call-${index}`, 'read', { path: '/repo/a.ts' })
        expect(guard.check('call-other', 'read', { path: '/repo/b.ts' })).toBeUndefined()
        for (let index = 0; index < MAX_IDENTICAL_CALLS - 1; index++) {
            expect(guard.check(`call-again-${index}`, 'read', { path: '/repo/a.ts' })).toBeUndefined()
        }
    })

    it('does not count a call id it saw already', () => {
        const guard = new LoopGuard()
        for (let index = 0; index < MAX_IDENTICAL_CALLS; index++) guard.check(`call-${index}`, 'read', { path: '/repo/a.ts' })
        expect(guard.check(`call-${MAX_IDENTICAL_CALLS - 1}`, 'read', { path: '/repo/a.ts' })).toBeUndefined()
    })

    it('does not count a call asked about again after another call of its parallel round', () => {
        const guard = new LoopGuard()
        for (let index = 0; index < MAX_IDENTICAL_CALLS - 1; index++) guard.check(`call-${index}`, 'read', { path: '/repo/a.ts' })
        // One round: the fifth a.ts read, then b.ts, then the a.ts read asked about again.
        expect(guard.check('round-a', 'read', { path: '/repo/a.ts' })).toBeUndefined()
        expect(guard.check('round-b', 'read', { path: '/repo/b.ts' })).toBeUndefined()
        expect(guard.check('round-a', 'read', { path: '/repo/a.ts' })).toBeUndefined()
        // b.ts broke the streak, so the next a.ts read is the first of a new one.
        expect(guard.check('next-a', 'read', { path: '/repo/a.ts' })).toBeUndefined()
    })

    it('gives a blocked call asked about again the same block', () => {
        const guard = new LoopGuard()
        for (let index = 0; index <= MAX_IDENTICAL_CALLS; index++) guard.check(`call-${index}`, 'read', { path: '/repo/a.ts' })
        guard.check('call-other', 'read', { path: '/repo/b.ts' })
        expect(guard.check(`call-${MAX_IDENTICAL_CALLS}`, 'read', { path: '/repo/a.ts' })).toContain('Stop retrying')
    })

    it('forgets the oldest call id past its bound', () => {
        const guard = new LoopGuard()
        guard.check('call-first', 'read', { path: '/repo/a.ts' })
        for (let index = 0; index < MAX_REMEMBERED_CALL_IDS; index++) guard.check(`call-${index}`, 'read', { path: `/repo/${index}.ts` })
        // Forgotten, so it counts as a new call again, after a different one: a streak of one.
        expect(guard.check('call-first', 'read', { path: '/repo/a.ts' })).toBeUndefined()
        for (let index = 0; index < MAX_IDENTICAL_CALLS - 1; index++) guard.check(`again-${index}`, 'read', { path: '/repo/a.ts' })
        expect(guard.check('again-last', 'read', { path: '/repo/a.ts' })).toBeDefined()
    })

    it('forgets everything on reset', () => {
        const guard = new LoopGuard()
        for (let index = 0; index <= MAX_IDENTICAL_CALLS; index++) guard.check(`call-${index}`, 'read', { path: '/repo/a.ts' })
        guard.reset()
        expect(guard.check('call-new', 'read', { path: '/repo/a.ts' })).toBeUndefined()
    })
})

describe('budgetRequest', () => {
    const prompt = userMessage('fix the bug', 1_000)
    const firstResult = toolResult('call-1', 2_000)

    it('adds nothing while the run has room', () => {
        const decision = budgetRequest({ messages: [prompt, firstResult], notes: [], step: WRAP_UP_AT_STEP - 1, elapsedMs: WRAP_UP_AFTER_MS - 1, now: 5 })
        expect(decision).toEqual({ messages: [prompt, firstResult], notes: [], notesChanged: false })
    })

    it('gives the wrap-up note at its step, after the newest message', () => {
        const decision = budgetRequest({ messages: [prompt, firstResult], notes: [], step: WRAP_UP_AT_STEP, elapsedMs: 0, now: 5 })
        expect(decision.added?.stage).toBe('wrap-up')
        expect(decision.added?.text).toMatch(/^\[System note, not from the user\].*do not start new approaches/i)
        expect(decision.messages).toEqual([prompt, firstResult, { role: 'user', content: decision.added?.text, timestamp: 5 }])
        expect(decision.notesChanged).toBe(true)
    })

    it('gives the wrap-up note at its time, even at an early step', () => {
        expect(budgetRequest({ messages: [prompt], notes: [], step: 3, elapsedMs: WRAP_UP_AFTER_MS, now: 5 }).added?.stage).toBe('wrap-up')
    })

    it('gives tools-off by step or by time, and only tools-off when both are due at once', () => {
        expect(budgetRequest({ messages: [prompt], notes: [], step: TOOLS_OFF_AT_STEP, elapsedMs: 0, now: 5 }).added?.stage).toBe('tools-off')
        const byTime = budgetRequest({ messages: [prompt], notes: [], step: 3, elapsedMs: TOOLS_OFF_AFTER_MS, now: 5 })
        expect(byTime.added?.stage).toBe('tools-off')
        expect(byTime.notes).toHaveLength(1)
        // Wrap-up is moot once tools are off: it is never given after.
        expect(budgetRequest({ messages: [prompt], notes: byTime.notes, step: 4, elapsedMs: TOOLS_OFF_AFTER_MS, now: 6 }).added).toBeUndefined()
    })

    it('gives each note once and keeps it at the same place in every later request', () => {
        const wrapUp = budgetRequest({ messages: [prompt, firstResult], notes: [], step: WRAP_UP_AT_STEP, elapsedMs: 0, now: 5 })
        const answer: Message = {
            role: 'assistant', content: [{ type: 'toolCall', id: 'call-2', name: 'read', arguments: {} }], api: 'openai-completions',
            provider: 'test', model: 'test', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'toolUse', timestamp: 3_000,
        }
        const secondResult = toolResult('call-2', 4_000)
        const later = budgetRequest({ messages: [prompt, firstResult, answer, secondResult], notes: wrapUp.notes, step: WRAP_UP_AT_STEP + 1, elapsedMs: 0, now: 9 })
        expect(later.added).toBeUndefined()
        expect(later.notesChanged).toBe(false)
        // The earlier request's messages are a prefix of this one's, note included.
        expect(later.messages.slice(0, wrapUp.messages.length)).toEqual(wrapUp.messages)
        expect(later.messages.slice(wrapUp.messages.length)).toEqual([answer, secondResult])

        const toolsOff = budgetRequest({ messages: [prompt, firstResult, answer, secondResult], notes: later.notes, step: TOOLS_OFF_AT_STEP, elapsedMs: 0, now: 12 })
        expect(toolsOff.added?.stage).toBe('tools-off')
        expect(toolsOff.messages.slice(0, later.messages.length)).toEqual(later.messages)
        expect(toolsOff.messages).toHaveLength(later.messages.length + 1)
    })

    it('moves a note whose message a compaction summarised to the end, and keeps it there', () => {
        const note: BudgetNote = { stage: 'wrap-up', text: 'wrap up', givenAt: 5, after: 'toolResult:gone' }
        const summary = userMessage('summary of the thread', 7_000)
        const moved = budgetRequest({ messages: [summary, firstResult], notes: [note], step: WRAP_UP_AT_STEP + 2, elapsedMs: 0, now: 9 })
        expect(moved.notesChanged).toBe(true)
        expect(moved.notes).toEqual([{ ...note, after: 'toolResult:call-1' }])
        expect(moved.messages.at(-1)).toEqual({ role: 'user', content: 'wrap up', timestamp: 5 })
        const next = budgetRequest({ messages: [summary, firstResult, toolResult('call-3', 8_000)], notes: moved.notes, step: WRAP_UP_AT_STEP + 3, elapsedMs: 0, now: 10 })
        expect(next.notesChanged).toBe(false)
        expect(next.messages.slice(0, moved.messages.length)).toEqual(moved.messages)
    })
})

describe('note texts', () => {
    it('say they hold for this request only and keep steps and limits from the user', () => {
        const toolsOff = budgetRequest({ messages: [userMessage('hi', 1)], notes: [], step: TOOLS_OFF_AT_STEP, elapsedMs: 0, now: 5 }).added?.text ?? ''
        const wrapUp = budgetRequest({ messages: [userMessage('hi', 1)], notes: [], step: WRAP_UP_AT_STEP, elapsedMs: 0, now: 5 }).added?.text ?? ''
        for (const text of [toolsOff, wrapUp, TOOLS_OFF_TEXT]) {
            expect(text).toContain('current request only')
            expect(text).toContain('Do not mention steps, limits or budgets to the user')
            expect(text).not.toContain('blocked you')
        }
    })
})

describe('piRunBudget', () => {
    const wrapUpNote: BudgetNote = { stage: 'wrap-up', text: 'wrap up', givenAt: 5, after: 'user:1' }
    const leaderBudget: PiRunBudget = { runId: 'run-1', piRun: 'entry-1', startedAt: 1_000, notes: [wrapUpNote] }

    it('keeps the stored budget for the same pi run', () => {
        expect(piRunBudget(leaderBudget, 'run-1', 'entry-1', 9_000)).toEqual({ budget: leaderBudget, started: false })
    })

    it('starts a late follower\'s pi run in the same bot run with no notes and its own clock', () => {
        expect(piRunBudget(leaderBudget, 'run-1', 'entry-7', 9_000)).toEqual({
            budget: { runId: 'run-1', piRun: 'entry-7', startedAt: 9_000, notes: [] }, started: true,
        })
    })

    it('starts fresh for a new bot run, and when nothing is stored', () => {
        expect(piRunBudget(leaderBudget, 'run-2', 'entry-1', 9_000).started).toBe(true)
        expect(piRunBudget(undefined, 'run-1', 'entry-1', 9_000)).toEqual({
            budget: { runId: 'run-1', piRun: 'entry-1', startedAt: 9_000, notes: [] }, started: true,
        })
    })

    it('leaves a new pi run its tools, even when the one before had them off', () => {
        const toolsOffBudget: PiRunBudget = { ...leaderBudget, notes: [{ ...wrapUpNote, stage: 'tools-off' }] }
        const { budget } = piRunBudget(toolsOffBudget, 'run-1', 'entry-7', 9_000)
        expect(toolsAreOff(budget.notes, 0)).toBe(false)
        expect(budgetRequest({ messages: [userMessage('follow-up', 9_000)], notes: budget.notes, step: 1, elapsedMs: 0, now: 9_000 }).added).toBeUndefined()
    })
})

describe('toolsAreOff', () => {
    it('is on once the tools-off note was given, or once the time ran out mid-round', () => {
        const toolsOffNote: BudgetNote = { stage: 'tools-off', text: 'off', givenAt: 1, after: 'user:1' }
        const wrapUpNote: BudgetNote = { ...toolsOffNote, stage: 'wrap-up' }
        expect(toolsAreOff([], 10 * MINUTE_MS)).toBe(false)
        expect(toolsAreOff([wrapUpNote], 10 * MINUTE_MS)).toBe(false)
        expect(toolsAreOff([toolsOffNote], 10 * MINUTE_MS)).toBe(true)
        expect(toolsAreOff([], TOOLS_OFF_AFTER_MS)).toBe(true)
    })
})
