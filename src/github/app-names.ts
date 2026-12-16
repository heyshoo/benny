// How a GitHub App's Durable Objects are named. Kept apart from `apps.ts`, which reads the Worker's
// env, so Node tests can load it.

/**
 * The Durable Object name for `name` (a thread id, a repo name, a branch name) under this App. The
 * original App keeps the bare name, so its stored objects stay where they are.
 */
export const objectNameFor = (app: { appId: number; isOriginal: boolean }, name: string) =>
    app.isOriginal ? name : `${app.appId}:${name}`

/**
 * The App id in a name `objectNameFor` built, or `undefined` for a bare name (the original App's).
 * Thread ids start with `github:`, and repo and branch names start with `<owner>/`, so a leading
 * `<digits>:` can only be an App id.
 */
export const appIdInObjectName = (objectName: string | undefined): number | undefined => {
    const prefix = objectName ? /^(\d+):/.exec(objectName) : null
    return prefix ? Number(prefix[1]) : undefined
}
