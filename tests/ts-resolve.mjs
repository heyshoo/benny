// Loaded by `pnpm test` (`--import`): source files import each other without the `.ts` ending, as
// the Worker bundler allows, and this hook adds it so node's test runner can load them too.
import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

registerHooks({
    resolve(specifier, context, nextResolve) {
        const relativeWithoutEnding = specifier.startsWith('.') && !/\.[cm]?[jt]s$/.test(specifier)
        if (relativeWithoutEnding && context.parentURL?.startsWith('file:')) {
            const withTsEnding = new URL(specifier + '.ts', context.parentURL)
            if (existsSync(fileURLToPath(withTsEnding))) return nextResolve(withTsEnding.href, context)
        }
        return nextResolve(specifier, context)
    },
})
