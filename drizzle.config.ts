import { defineConfig } from 'drizzle-kit'

// `pnpm db:generate` writes migrations for `src/db/schema.ts` into `migrations/`, flat
// (`0000_name.sql`), which `cf d1 migrations apply` reads (docs/learnings/d1-drizzle-cf.md).
export default defineConfig({
    dialect: 'sqlite',
    schema: './src/db/schema.ts',
    out: './migrations',
})
