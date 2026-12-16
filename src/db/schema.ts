import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// The `APPS_DB` D1 tables: the GitHub Apps Benny answers as besides the one in the Worker's own
// secrets (docs/multi-app/plan.md). Secrets are AES-GCM with APP_SECRETS_KEY (src/github/app-secrets.ts).
// Migrations come from `pnpm db:generate`; never write one by hand.

export const githubApps = sqliteTable('github_apps', {
    appId: integer('app_id').primaryKey(),
    /** `github.com/apps/<slug>`: what a mention matches. */
    slug: text('slug').notNull().unique(),
    /** The numeric id of the `<slug>[bot]` account. */
    botUserId: integer('bot_user_id').notNull(),
    webhookSecretEncrypted: text('webhook_secret_encrypted').notNull(),
    privateKeyEncrypted: text('private_key_encrypted').notNull(),
    /** JSON list; empty means only pi, `["*"]` means every harness. */
    allowedHarnesses: text('allowed_harnesses').notNull().default('[]'),
    /** JSON list of model providers; empty means only the default model's, `["*"]` means all. */
    allowedProviders: text('allowed_providers').notNull().default('[]'),
    createdAt: integer('created_at').notNull(),
})

/** Per-App values of Worker variables, such as OPENCODE_API_KEY; no row means the Worker's own value. */
export const appSettings = sqliteTable('app_settings', {
    appId: integer('app_id').notNull().references(() => githubApps.appId, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    valueEncrypted: text('value_encrypted').notNull(),
}, (table) => [primaryKey({ columns: [table.appId, table.name] })])
