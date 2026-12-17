import { execFile } from 'node:child_process'
import { createPrivateKey } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { encryptAppSecret } from '../src/github/app-secrets.ts'

// Adds one GitHub App to the `github_apps` table, encrypting its webhook secret and private key with
// the same function the Worker decrypts with (`src/github/app-secrets.ts`). It reads the App that
// `pnpm app:create` saved to `.env.apps/<slug>.json` and writes the row through the `cf` CLI, so no
// plain secret leaves this machine, and the SQL reaches neither a shell nor a log line.
// Usage: pnpm app:add <slug> [--harnesses pi] [--providers opencode-go] [--remote]
//   --harnesses  comma list of harnesses the App may use; none means only the default (`pi`)
//   --providers  comma list of model providers; none means only the default model's provider
//   --remote     write to the production database, with APP_SECRETS_KEY_PRODUCTION as the key
//
// The local database is miniflare's own sqlite file, because this `cf` version's local explorer API
// has no D1 query endpoint (`cf d1 query --local` answers 404, and `cf d1 migrations apply --local`
// still works).

/** The `APPS_DB` D1 database (`cloudflare.config.ts`); `cf d1` takes the id, not the binding name.
 *  `.env.production`, when there is one, overrides `.env` (package.json), so `--remote` writes to the deployed account's database. */
const DATABASE_ID = process.env.APPS_DB_ID
if (!DATABASE_ID) throw new Error('Set APPS_DB_ID in .env: the id of this account\'s APPS_DB D1 database.')

const usage = 'Usage: pnpm app:add <slug> [--harnesses pi] [--providers opencode-go] [--remote]'

/** One field of the JSON that `pnpm app:create` saved. */
type SavedApp = {
    app_id: number; slug: string; owner?: string; html_url?: string; client_id?: string
    client_secret?: string; webhook_secret: string; private_key: string
}

/** A comma list as a JSON list of names; absent or empty gives `[]`, which the Worker reads as defaults only. */
const commaList = (value: string | undefined) => (value ?? '').split(',').map((name) => name.trim()).filter(Boolean)

/** A text as a SQL literal. All the values here are base64, digits or JSON, but a quote is still doubled. */
const sqlText = (value: string) => `'${value.replace(/'/g, "''")}'`

/** Miniflare's own sqlite files, one per local D1 database, next to `cloudflare.config.ts`. */
const LOCAL_DATABASE_DIRECTORY = '.cloudflare/state/v3/d1/miniflare-D1DatabaseObject'

const runCfQuery = (cwd: string, sql: string, remote: boolean) => new Promise<void>((resolve, reject) => {
    const args = ['d1', 'query', DATABASE_ID, '--sql', sql, ...(remote ? [] : ['--local'])]
    execFile('cf', args, { cwd }, (error, _stdout, stderr) => {
        if (!error) resolve()
        else reject(new Error(stderr.trim() || error.message))
    })
})

/** Writes the SQL to the local database file; `cf d1 query --local` has no endpoint in this cf version. */
const runLocalQuery = (sql: string) => new Promise<void>((resolve, reject) => {
    const directory = join(process.cwd(), LOCAL_DATABASE_DIRECTORY)
    const databaseFiles = readdirSync(directory)
        .filter((fileName) => fileName.endsWith('.sqlite') && fileName !== 'metadata.sqlite')
    if (databaseFiles.length !== 1) {
        reject(new Error(`Expected one local D1 file in ${directory}; found ${databaseFiles.length}.`))
        return
    }
    // The SQL goes in on stdin, so it never shows in the process list.
    const localDatabase = execFile('sqlite3', ['-batch', join(directory, databaseFiles[0])], (error, _stdout, stderr) => {
        if (!error) resolve()
        else reject(new Error(stderr.trim() || error.message))
    })
    localDatabase.stdin?.end(sql)
})

/** Runs the query: locally, then as a local sqlite write; in production, from the repo then from the scratch directory. */
const runQuery = async (sql: string, remote: boolean): Promise<void> => {
    if (!remote) {
        try {
            return await runCfQuery(process.cwd(), sql, false)
        } catch {
            return runLocalQuery(sql)
        }
    }
    try {
        return await runCfQuery(process.cwd(), sql, true)
    } catch {
        return runCfQuery(tmpdir(), sql, true)
    }
}

const { positionals, values: options } = parseArgs({
    allowPositionals: true,
    options: {
        harnesses: { type: 'string' },
        providers: { type: 'string' },
        remote: { type: 'boolean', default: false },
    },
})

const slug = positionals[0]
if (!slug || positionals.length > 1) {
    console.error(usage)
    process.exit(1)
}

const savedPath = join(process.cwd(), '.env.apps', `${slug}.json`)
const savedText = await readFile(savedPath, 'utf8').catch(() => undefined)
if (savedText === undefined) {
    console.error(`No ${savedPath}. Create the App first: pnpm app:create ${slug}`)
    process.exit(1)
}
const savedApp = JSON.parse(savedText) as SavedApp
if (typeof savedApp.app_id !== 'number' || !savedApp.webhook_secret || !savedApp.private_key) {
    console.error(`${savedPath} needs app_id, webhook_secret and private_key. Create the App again: pnpm app:create ${slug}`)
    process.exit(1)
}

const keyVariable = options.remote ? 'APP_SECRETS_KEY_PRODUCTION' : 'APP_SECRETS_KEY'
const keyBase64 = process.env[keyVariable]
if (!keyBase64) {
    console.error(options.remote
        ? 'Set APP_SECRETS_KEY_PRODUCTION in .env: the key the production Worker decrypts with.'
        : 'Set APP_SECRETS_KEY in .env: the key the Worker decrypts with.')
    process.exit(1)
}

// GitHub hands out PKCS#1 keys and the Workers runtime needs PKCS#8, so convert before encrypting.
const pkcs8PrivateKey = createPrivateKey(savedApp.private_key).export({ type: 'pkcs8', format: 'pem' }).toString()

const botUserResponse = await fetch(`https://api.github.com/users/${encodeURIComponent(`${savedApp.slug}[bot]`)}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'benny-app-add' },
})
const botUser = await botUserResponse.json() as { id?: number; message?: string }
if (!botUserResponse.ok || typeof botUser.id !== 'number') {
    console.error(`GitHub answered ${botUserResponse.status} for ${savedApp.slug}[bot]: ${botUser.message ?? 'no id'}. ` +
        'Install the App, then run this again.')
    process.exit(1)
}

const appendedRow = [
    `${savedApp.app_id}`,
    sqlText(savedApp.slug),
    `${botUser.id}`,
    sqlText(await encryptAppSecret(savedApp.webhook_secret, keyBase64)),
    sqlText(await encryptAppSecret(pkcs8PrivateKey, keyBase64)),
    sqlText(JSON.stringify(commaList(options.harnesses))),
    sqlText(JSON.stringify(commaList(options.providers))),
    `${Date.now()}`,
]
const sql = `INSERT INTO github_apps (app_id, slug, bot_user_id, webhook_secret_encrypted, private_key_encrypted, ` +
    `allowed_harnesses, allowed_providers, created_at) VALUES (${appendedRow.join(', ')}) ` +
    'ON CONFLICT(app_id) DO UPDATE SET slug = excluded.slug, bot_user_id = excluded.bot_user_id, ' +
    'webhook_secret_encrypted = excluded.webhook_secret_encrypted, private_key_encrypted = excluded.private_key_encrypted, ' +
    'allowed_harnesses = excluded.allowed_harnesses, ' +
    'allowed_providers = excluded.allowed_providers'

try {
    await runQuery(sql, options.remote)
} catch (error) {
    console.error(`Could not write the row: ${(error as Error).message}`)
    process.exit(1)
}

// Never the key or a secret: only which App went where.
console.log(JSON.stringify({ added: savedApp.slug, appId: savedApp.app_id, target: options.remote ? 'remote' : 'local' }))
console.log("Turn on the webhook in the App's settings (General → Webhook → Active)")
