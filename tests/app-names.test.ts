import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { appIdInObjectName, objectNameFor } from '../src/github/app-names.ts'

// Checks of how each GitHub App's Durable Objects are named (src/github/app-names.ts), and a scan of
// `src/` that fails when a lookup builds a name without the App: two Apps on one repo would then
// share a thread, a repo copy or a branch, and nothing else would notice (docs/multi-app/plan.md).

const originalApp = { appId: 111, isOriginal: true }
const otherApp = { appId: 5944230, isOriginal: false }

test('the original App keeps bare names', () => {
    assert.equal(objectNameFor(originalApp, 'github:owner/repo:issue:5'), 'github:owner/repo:issue:5')
})

test('another App prefixes its id', () => {
    assert.equal(objectNameFor(otherApp, 'github:owner/repo:issue:5'), '5944230:github:owner/repo:issue:5')
    assert.equal(objectNameFor(otherApp, 'owner/repo'), '5944230:owner/repo')
})

test('the App id comes back out of every kind of name', () => {
    for (const name of ['github:owner/repo:issue:5', 'owner/repo', 'owner/repo@bobby/fix', '123/repo', '123/repo@x:y']) {
        assert.equal(appIdInObjectName(objectNameFor(otherApp, name)), otherApp.appId, name)
        assert.equal(appIdInObjectName(objectNameFor(originalApp, name)), undefined, name)
    }
    assert.equal(appIdInObjectName(undefined), undefined)
})

/**
 * Lookups that may skip `objectNameFor`, each with why. A line matches when it holds the text.
 * Anything else that names a Durable Object must call `objectNameFor` on the same line.
 */
const NAMED_WITHOUT_APP_ON_PURPOSE: { file: string; text: string; why: string }[] = [
    { file: 'src/index.ts', text: 'getAgentByName(env.PI_AGENT', why: '/mcp: only the original App mints task tokens' },
    { file: 'src/dev-routes.ts', text: 'getAgentByName(env.PI_AGENT', why: 'dev routes fire the original App\'s crons' },
    { file: 'src/agent-worker.ts', text: 'getByName(agentName)', why: 'named by the PiAgent id, which already differs per App' },
    { file: 'src/sandbox-worker.ts', text: 'getByName(sandboxName)', why: 'named by the PiAgent id' },
    { file: 'src/sandbox-client.ts', text: 'getByName(sandboxName)', why: 'named by the PiAgent id' },
    { file: 'src/public-repo.ts', text: 'publicRepoObjectName(', why: 'public repo copies are public data, shared on purpose' },
    { file: 'src/codemode.ts', text: 'crypto.randomUUID()', why: 'a fresh object per script' },
    { file: 'src/pi-agent.ts', text: 'this.#repoName()', why: '`useRepo` stored the name with the App' },
    { file: 'src/pi-agent.ts', text: 'getByName(repoName)', why: '`repoName` comes from `#repoName()`' },
    { file: 'src/pi-agent.ts', text: '.getByName(name)', why: '`#branchStub` builds `name` with `objectNameFor` above it' },
]

const sourceFiles = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(join(directory, entry.name)) : entry.name.endsWith('.ts') ? [join(directory, entry.name)] : [])

test('every Durable Object lookup names the App, or is listed with a reason', () => {
    const unlisted: string[] = []
    for (const file of sourceFiles('src')) {
        readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
            if (!/getByName\(|getAgentByName\(|idFromName\(/.test(line) || /^\s*(\/\/|\*)/.test(line)) return
            if (line.includes('objectNameFor(')) return
            if (NAMED_WITHOUT_APP_ON_PURPOSE.some((allowed) => allowed.file === file && line.includes(allowed.text))) return
            unlisted.push(`${file}:${index + 1}: ${line.trim()}`)
        })
    }
    assert.deepEqual(unlisted, [], 'name these objects with objectNameFor, or list them with a reason')
})

test('`#branchStub` builds its name with objectNameFor', () => {
    const piAgent = readFileSync('src/pi-agent.ts', 'utf8')
    const branchStub = piAgent.slice(piAgent.indexOf('#branchStub('), piAgent.indexOf('.getByName(name)'))
    assert.match(branchStub, /objectNameFor\(/)
})
