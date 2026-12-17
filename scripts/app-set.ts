import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { encryptAppSecret } from '../src/github/app-secrets.ts'

// Sets one per-App value of a Worker variable in `app_settings`, encrypted with the same key rule as
// `pnpm app:add`. The value arrives on stdin, never on the command line, so it stays out of shell
// history and the process list; the SQL then goes to the `cf` CLI and is never printed.
//
// Usage: pnpm app:set <appId> <NAME> [--remote]   (the value on stdin, one trailing newline dropped)
//   --remote  write to the production database, with APP_SECRETS_KEY_PRODUCTION as the key
//
// The local database is miniflare's own sqlite file, because this `cf` version's local explorer API
// has no D1 query endpoint (`cf d1 query --local` answers 404, and `cf d1 migrations apply --local`
// still works).

/** The `APPS_DB` D1 database (`cloudflare.config.ts`); `cf d1` takes the id, not the binding name.
 *  `.env.production`, when there is one, overrides `.env` (package.json), so `--remote` writes to the deployed account's database. */
const DATABASE_ID = process.env.APPS_DB_ID
if (!DATABASE_ID) throw new Error('Set APPS_DB_ID in .env: the id of this account\'s APPS_DB D1 database.')

const usage = 'Usage: pnpm app:set <appId> <NAME> [--remote]  (the value on stdin)'

/** A text as a SQL literal. The values here are base64, but a quote is still doubled. */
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
    options: { remote: { type: 'boolean', default: false } },
})

const [appIdText, name] = positionals
if (!appIdText || !name || positionals.length > 2 || !/^\d+$/.test(appIdText) || !/^[A-Z][A-Z0-9_]*$/.test(name)) {
    console.error(usage)
    process.exit(1)
}
const appId = Number(appIdText)

const keyVariable = options.remote ? 'APP_SECRETS_KEY_PRODUCTION' : 'APP_SECRETS_KEY'
const keyBase64 = process.env[keyVariable]
if (!keyBase64) {
    console.error(options.remote
        ? 'Set APP_SECRETS_KEY_PRODUCTION in .env: the key the production Worker decrypts with.'
        : 'Set APP_SECRETS_KEY in .env: the key the Worker decrypts with.')
    process.exit(1)
}

const plainText = readFileSync(0, 'utf8').replace(/\r?\n$/, '')
if (!plainText) {
    console.error('No value on stdin. Example: echo -n "$OPENCODE_API_KEY" | pnpm app:set <appId> <NAME>')
    process.exit(1)
}

const sql = 'INSERT INTO app_settings (app_id, name, value_encrypted) ' +
    `VALUES (${appId}, ${sqlText(name)}, ${sqlText(await encryptAppSecret(plainText, keyBase64))}) ` +
    'ON CONFLICT(app_id, name) DO UPDATE SET value_encrypted = excluded.value_encrypted'

try {
    await runQuery(sql, options.remote)
} catch (error) {
    console.error(`Could not write the setting: ${(error as Error).message}`)
    process.exit(1)
}

// Never the value: only which setting went where.
console.log(JSON.stringify({ set: name, appId, target: options.remote ? 'remote' : 'local' }))
