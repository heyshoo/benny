import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { workspaceTools } from '../src/workspace-tools.ts'

// Checks that the file tools over another object's copy (RepoDO, BranchDO) open a client per call
// and always close it: an open client keeps that object awake, and billed, until it is closed.

type FakeClient = { opened: number; closed: number }

/** A client whose `fs` answers `stat` and `readFile`, or throws `fsError` on every call. */
const fakeClient = (counts: FakeClient, fsError?: Error) => {
    counts.opened += 1
    const fs = new Proxy({}, {
        get: (_target, method) => async () => {
            if (fsError) throw fsError
            if (method === 'stat') return { type: 'file', size: 5 }
            if (method === 'readFile') return new TextEncoder().encode('hello')
            return undefined
        },
    })
    return { fs, runtime: {}, git: {}, then: undefined, [Symbol.dispose]: () => { counts.closed += 1 } }
}

const options = { currentRunId: async () => 'run-test' }

const toolNamed = (extension: ReturnType<typeof workspaceTools>, name: string) => {
    const found = extension.tools?.find((tool) => tool.name === name)
    if (!found) throw new Error(`no tool ${name}`)
    return found as unknown as { execute: (args: unknown, api: { callId: string }) => Promise<{ isError?: boolean }> }
}

describe('remote workspace tools', () => {
    test('each call opens its own client and closes it', async () => {
        const counts = { opened: 0, closed: 0 }
        const read = toolNamed(workspaceTools({ open: () => fakeClient(counts) as never }, options), 'read')
        await read.execute({ path: '/repo/a.txt' }, { callId: 'call-1' })
        await read.execute({ path: '/repo/b.txt' }, { callId: 'call-2' })
        assert.deepEqual(counts, { opened: 2, closed: 2 })
    })

    test('a call that fails still closes its client', async () => {
        const counts = { opened: 0, closed: 0 }
        const read = toolNamed(workspaceTools({ open: () => fakeClient(counts, new Error('object gone')) as never }, options), 'read')
        await read.execute({ path: '/repo/a.txt' }, { callId: 'call-1' }).catch(() => undefined)
        assert.deepEqual(counts, { opened: 1, closed: 1 })
    })

    test('a refused call never opens a client', async () => {
        const counts = { opened: 0, closed: 0 }
        const read = toolNamed(workspaceTools({ open: () => fakeClient(counts) as never }, options), 'read')
        const result = await read.execute({ path: '/repo/.env' }, { callId: 'call-1' })
        assert.equal(result.isError, true)
        assert.deepEqual(counts, { opened: 0, closed: 0 })
    })

    test('a public repo call closes the client its repo opened', async () => {
        const counts = { opened: 0, closed: 0 }
        const repoTools = workspaceTools({ workspaceFor: () => fakeClient(counts) as never, description: 'The repo.' }, options)
        const read = toolNamed(repoTools, 'read')
        await read.execute({ path: '/repo/a.txt', repo: 'octo/demo' }, { callId: 'call-1' })
        assert.deepEqual(counts, { opened: 1, closed: 1 })
    })
})
