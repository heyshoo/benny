/** One day in milliseconds, for the idle limits below. */
export const DAY_MS = 24 * 60 * 60 * 1000

/** A public repo copy (`RepoDO` named `public:<owner>/<repo>`) is deleted this long after its last use. */
export const PUBLIC_COPY_IDLE_DAYS = 7
/** A thread's saved Claude Code transcript (`AgentDO`) is deleted this long after the thread's last task. */
export const TRANSCRIPT_IDLE_DAYS = 30

/**
 * What an idle alarm does when it fires: delete, or check again at `nextCheckAt`. A copy never
 * used (`lastUsedAt` undefined) counts as idle.
 */
export const idleAlarmDecision = ({ lastUsedAt, now, idleMs }: { lastUsedAt: number | undefined; now: number; idleMs: number }):
    { expired: true } | { expired: false; nextCheckAt: number } => {
    const usedAt = lastUsedAt ?? 0
    return now - usedAt < idleMs ? { expired: false, nextCheckAt: usedAt + idleMs } : { expired: true }
}
