import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { execFile } from 'node:child_process'

// Creates a GitHub App that Benny can answer as, through GitHub's manifest flow: a page on
// localhost posts the manifest, you click Create on GitHub, and the redirect's code is exchanged
// for the App's id, private key and webhook secret, saved to `.env.apps/<slug>.json` (gitignored)
// for `pnpm app:add`. The permissions are the minimal set Benny's code uses (docs/multi-app/plan.md).
//
// Usage: pnpm app:create <name> [--org <org>] [--webhook-on]
//   --org         create it under an organization instead of your personal account
//   --webhook-on  start with the webhook on; off by default until the Worker knows the App

const { positionals, values: options } = parseArgs({
    allowPositionals: true,
    options: { org: { type: 'string' }, 'webhook-on': { type: 'boolean', default: false } },
})
const appName = positionals[0]
if (!appName) {
    console.error('Usage: pnpm app:create <name> [--org <org>] [--webhook-on]')
    process.exit(1)
}
const publicBaseUrl = process.env.PUBLIC_BASE_URL_PRODUCTION?.replace(/\/$/, '')
if (!publicBaseUrl) {
    console.error('Set PUBLIC_BASE_URL_PRODUCTION in .env: the App\'s webhook points at it.')
    process.exit(1)
}

const port = 3999
// Ties GitHub's redirect to this run, so a stray request to the callback is refused.
const state = randomBytes(16).toString('hex')
const githubNewAppUrl = options.org
    ? `https://github.com/organizations/${encodeURIComponent(options.org)}/settings/apps/new`
    : 'https://github.com/settings/apps/new'

const manifest = {
    name: appName,
    url: publicBaseUrl,
    hook_attributes: { url: `${publicBaseUrl}/api/webhooks/github`, active: options['webhook-on'] },
    redirect_url: `http://localhost:${port}/callback`,
    // Installable by any account, so the people it is for can install it on their repos.
    public: true,
    default_permissions: {
        contents: 'write',
        issues: 'write',
        pull_requests: 'write',
        metadata: 'read',
        checks: 'read',
        statuses: 'read',
        actions: 'read',
        members: 'read',
    },
    default_events: ['issue_comment', 'pull_request', 'pull_request_review_comment', 'push'],
}

const escapeAttribute = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

const exchangeCodeAndSave = async (code) => {
    const conversion = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, {
        method: 'POST',
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'benny-app-create' },
    })
    const app = await conversion.json()
    if (!conversion.ok) throw new Error(`GitHub answered ${conversion.status}: ${app.message}`)
    const directory = join(process.cwd(), '.env.apps')
    mkdirSync(directory, { recursive: true })
    const file = join(directory, `${app.slug}.json`)
    writeFileSync(file, JSON.stringify({
        app_id: app.id, slug: app.slug, owner: app.owner?.login, html_url: app.html_url,
        client_id: app.client_id, client_secret: app.client_secret,
        webhook_secret: app.webhook_secret, private_key: app.pem,
    }, null, 2))
    chmodSync(file, 0o600)
    return { app, file }
}

const server = createServer(async (request, response) => {
    const url = new URL(request.url, `http://localhost:${port}`)
    if (url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html' })
        response.end(`<!doctype html><meta charset="utf-8"><title>Create ${escapeAttribute(appName)}</title>
<form method="post" action="${githubNewAppUrl}?state=${state}">
<input type="hidden" name="manifest" value="${escapeAttribute(JSON.stringify(manifest))}">
<p>Creates the GitHub App <b>${escapeAttribute(appName)}</b> on ${options.org ? `the organization <b>${escapeAttribute(options.org)}</b>` : 'your personal account'}.</p>
<button type="submit">Continue to GitHub</button></form>`)
        return
    }
    if (url.pathname !== '/callback') {
        response.writeHead(404).end()
        return
    }
    if (url.searchParams.get('state') !== state) {
        response.writeHead(400).end('state does not match this run')
        return
    }
    try {
        const { app, file } = await exchangeCodeAndSave(url.searchParams.get('code') ?? '')
        response.writeHead(200, { 'content-type': 'text/plain' }).end(`Created ${app.slug} (id ${app.id}). You can close this tab.`)
        // Never the key or secrets: only where they were saved.
        console.log(JSON.stringify({ created: app.slug, appId: app.id, htmlUrl: app.html_url, saved: file }))
        process.exit(0)
    } catch (error) {
        response.writeHead(500).end(String(error))
        console.error(String(error))
        process.exit(1)
    }
})

server.listen(port, () => {
    const pageUrl = `http://localhost:${port}/`
    console.log(`Opening ${pageUrl}`)
    execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [pageUrl], () => {})
})
