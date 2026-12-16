import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { CLAUDE_CODE_MODEL_IDS, parseModelChoice, PI_MODEL_IDS } from '../src/model-choice.ts'

// Checks of how a request picks its model (src/model-choice.ts): only the word right after the
// @handle counts, and no ordinary sentence ever switches the model.

test('a pi model right after the mention is chosen', () => {
    assert.deepEqual(parseModelChoice('@bobby-sb kimi-k3 fix the login', 'bobby-sb'),
        { harness: 'pi', provider: 'opencode-go', modelId: 'kimi-k3', word: 'kimi-k3' })
    assert.equal(parseModelChoice('hey @benny-beta GLM-5.3 explain this', 'benny-beta')?.modelId, 'glm-5.3')
})

test('a Claude Code word picks the Claude Code model', () => {
    assert.deepEqual(parseModelChoice('@bobby-sb opus review this PR', 'bobby-sb'),
        { harness: 'claude-code', provider: 'anthropic', modelId: CLAUDE_CODE_MODEL_IDS.opus, word: 'opus' })
})

test('a model named anywhere else does not count', () => {
    assert.equal(parseModelChoice('@bobby-sb please use kimi-k3 for this', 'bobby-sb'), undefined)
    assert.equal(parseModelChoice('kimi-k3 @bobby-sb fix it', 'bobby-sb'), undefined)
    assert.equal(parseModelChoice('@bobby-sb-old kimi-k3 fix it', 'bobby-sb'), undefined)
    assert.equal(parseModelChoice('@bobby-sb', 'bobby-sb'), undefined)
})

test('words that name Object.prototype members are not models', () => {
    // fast-check found `constructor`: a plain lookup returned `Object` itself as the model id.
    for (const word of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
        assert.equal(parseModelChoice(`@bobby-sb ${word} fix it`, 'bobby-sb'), undefined, word)
    }
})

test('models that train on prompts cannot be picked', () => {
    for (const id of ['iceman-contributor-free', 'muse-spark-1.3-contributor']) {
        assert.equal(PI_MODEL_IDS.includes(id), false)
        assert.equal(parseModelChoice(`@bobby-sb ${id} hi`, 'bobby-sb'), undefined)
    }
})

const knownWords = new Set([...PI_MODEL_IDS, ...Object.keys(CLAUDE_CODE_MODEL_IDS)])

test('no word that is not a model id ever picks a model', () => {
    fc.assert(fc.property(
        fc.stringMatching(/^[a-z0-9.-]{1,20}$/).filter((word) => !knownWords.has(word)),
        fc.string({ maxLength: 80 }),
        (firstWord, rest) => parseModelChoice(`@bobby-sb ${firstWord} ${rest}`, 'bobby-sb') === undefined,
    ))
})

test('every model id right after the mention picks that model', () => {
    fc.assert(fc.property(fc.constantFrom(...PI_MODEL_IDS), fc.string({ maxLength: 80 }), (id, rest) =>
        parseModelChoice(`@bobby-sb ${id} ${rest}`, 'bobby-sb')?.modelId === id))
})

test('every pickable pi model is an OpenCode Go model with its compaction point', async () => {
    // A model missing from `modelsInUse` keeps pi-durable's default compaction, near its full window,
    // so a thread switched to it runs far past the 500k Benny compacts at (src/harness.ts).
    const { OPENCODE_GO_MODELS } = await import('@earendil-works/pi-ai/providers/opencode-go.models')
    const { modelsInUse } = await import('../src/models.ts')
    const inUse = new Set(modelsInUse.map((model) => `${model.provider}/${model.id}`))
    for (const id of PI_MODEL_IDS) {
        assert.ok(id in OPENCODE_GO_MODELS, `${id} is not an OpenCode Go model`)
        assert.ok(inUse.has(`opencode-go/${id}`), `${id} is not in modelsInUse`)
    }
    assert.equal(new Set(PI_MODEL_IDS).size, PI_MODEL_IDS.length, 'a model is listed twice')
})
