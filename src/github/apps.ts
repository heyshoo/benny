import { env } from 'cloudflare:workers'
import { decryptAppSecret } from './app-secrets'
import { appIdInObjectName } from './app-names'
import { appsDatabase, findAppRow, listAppSettingRows } from '../db/queries/apps'

// The GitHub Apps Benny answers as. The original App lives in the Worker's own secrets
// (`GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, ...) and keeps today's Durable Object names; every other
// App is a row in the `APPS_DB` D1 database, and its objects' names start with `<appId>:`, so two
// Apps on one repo never share a thread, a repo copy or a branch (docs/multi-app/plan.md).

/** What Benny runs a request on: pi-durable or Claude Code. */
export type HarnessName = 'pi' | 'claude-code'

export type GitHubApp = {
    appId: number
    /** `github.com/apps/<slug>`: what a mention matches. */
    slug: string
    /** The numeric id of the `<slug>[bot]` account. */
    botUserId: number
    webhookSecret: string
    privateKey: string
    /** True only for the original App: its objects keep the names they had before multi-App. */
    isOriginal: boolean
    /** Harness names, or `*`. Empty means only `pi`. */
    allowedHarnesses: readonly string[]
    /** Model providers, such as `opencode-go`, or `*`. Empty means only the default model's. */
    allowedProviders: readonly string[]
    /** This App's own values of Worker variables, decrypted; read them through `appSetting`. */
    settings: Readonly<Record<string, string>>
}

/** The original App's id, from the Worker's secrets. */
export const originalAppId = () => Number(env.GITHUB_APP_ID)

// Built once per isolate, so `loadApp` hands out the same object each time and callers can cache on it.
let originalAppValue: GitHubApp | undefined
const originalApp = (): GitHubApp => originalAppValue ??= ({
    appId: originalAppId(),
    slug: env.BOT_USERNAME,
    botUserId: Number(env.BOT_USER_ID),
    webhookSecret: env.GITHUB_WEBHOOK_SECRET!,
    privateKey: env.GITHUB_PRIVATE_KEY!,
    isOriginal: true,
    allowedHarnesses: ['*'],
    allowedProviders: ['*'],
    settings: {},
})

const readAppFromDatabase = async (appId: number): Promise<GitHubApp | undefined> => {
    const database = appsDatabase(env.APPS_DB)
    const row = await findAppRow(database, appId)
    if (!row) return undefined
    const key = env.APP_SECRETS_KEY!
    const settings: Record<string, string> = {}
    for (const setting of await listAppSettingRows(database, appId)) settings[setting.name] = await decryptAppSecret(setting.valueEncrypted, key)
    return {
        appId: row.appId,
        slug: row.slug,
        botUserId: row.botUserId,
        webhookSecret: await decryptAppSecret(row.webhookSecretEncrypted, key),
        privateKey: await decryptAppSecret(row.privateKeyEncrypted, key),
        isOriginal: false,
        allowedHarnesses: JSON.parse(row.allowedHarnesses) as string[],
        allowedProviders: JSON.parse(row.allowedProviders) as string[],
        settings,
    }
}

/** How long an isolate trusts a loaded App before reading D1 again, so `pnpm app:set` takes effect. */
const APP_CACHE_MS = 60_000
const loadedApps = new Map<number, { app: Promise<GitHubApp | undefined>; loadedAt: number }>()

/** The App with this id, or `undefined` when Benny does not know it. */
export const loadApp = (appId: number): Promise<GitHubApp | undefined> => {
    if (appId === originalAppId()) return Promise.resolve(originalApp())
    const cached = loadedApps.get(appId)
    if (cached && Date.now() - cached.loadedAt < APP_CACHE_MS) return cached.app
    const app = readAppFromDatabase(appId)
    loadedApps.set(appId, { app, loadedAt: Date.now() })
    // A failed read must not stay cached.
    app.catch(() => loadedApps.delete(appId))
    return app
}

/** Like `loadApp`, but throws for an App Benny does not know. */
export const requireApp = async (appId: number): Promise<GitHubApp> => {
    const app = await loadApp(appId)
    if (!app) throw new Error(`GitHub App ${appId} is not known to Benny`)
    return app
}

/** A Worker variable as this App sees it: its own value from D1, else the Worker's. */
export const appSetting = (app: GitHubApp, name: string): string | undefined =>
    app.settings[name] ?? (env as unknown as Record<string, string | undefined>)[name]

export { objectNameFor } from './app-names'

/** Whether an App's allow-list (`allowedProviders`, `allowedHarnesses`) permits this value: `*` permits every one. */
export const listAllows = (list: readonly string[], value: string) => list.includes('*') || list.includes(value)

/** The App an object name was built for by `objectNameFor`: a bare name is the original App's. */
export const appIdOfObjectName = (objectName: string | undefined): number =>
    appIdInObjectName(objectName) ?? originalAppId()
