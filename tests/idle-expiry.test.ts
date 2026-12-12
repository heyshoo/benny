import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DAY_MS, idleAlarmDecision } from '../src/idle-expiry.ts'

// Checks of the idle alarm's choice (src/idle-expiry.ts): a copy used within the limit gets a new
// alarm at its last use plus the limit; one idle for the whole limit, or never used, is deleted.

const idleMs = 7 * DAY_MS
const now = 100 * DAY_MS

test('a copy used within the limit is checked again at its last use plus the limit', () => {
    assert.deepEqual(idleAlarmDecision({ lastUsedAt: now - 2 * DAY_MS, now, idleMs }), { expired: false, nextCheckAt: now + 5 * DAY_MS })
})

test('a copy idle for the whole limit is deleted', () => {
    assert.deepEqual(idleAlarmDecision({ lastUsedAt: now - idleMs, now, idleMs }), { expired: true })
    assert.deepEqual(idleAlarmDecision({ lastUsedAt: now - 30 * DAY_MS, now, idleMs }), { expired: true })
})

test('a copy with no recorded use is deleted', () => {
    assert.deepEqual(idleAlarmDecision({ lastUsedAt: undefined, now, idleMs }), { expired: true })
})
