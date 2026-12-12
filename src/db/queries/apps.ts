import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { appSettings, githubApps } from '../schema'

// Reads of the `APPS_DB` tables for `src/github/apps.ts`. The rows still hold ciphertext here.

export type AppsDatabase = ReturnType<typeof drizzle>

export const appsDatabase = (binding: D1Database): AppsDatabase => drizzle(binding)

export const findAppRow = async (database: AppsDatabase, appId: number) =>
    (await database.select().from(githubApps).where(eq(githubApps.appId, appId)).limit(1))[0]

export const listAppSettingRows = (database: AppsDatabase, appId: number) =>
    database.select({ name: appSettings.name, valueEncrypted: appSettings.valueEncrypted })
        .from(appSettings).where(eq(appSettings.appId, appId))
