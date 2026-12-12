import { OPENCODE_GO_MODELS } from '@earendil-works/pi-ai/providers/opencode-go.models'

// Which model a request asked for: the word right after the bot's @handle, such as
// `@bobby-sb kimi-k3 fix the login`. `bot.ts` reads it and `PiAgent` switches the thread to it.
// Only the word in that one place counts, so "use kimi-k3 later" in a sentence never switches.

export type HarnessKind = 'pi' | 'claude-code'

export type ModelChoice = {
    harness: HarnessKind
    /** Checked against the App's `allowedProviders`. */
    provider: 'opencode-go' | 'anthropic'
    modelId: string
    /** The word as the requester wrote it, for replies. */
    word: string
}

/**
 * The OpenCode Go models a request may pick on pi: each answered six real requests correctly in the
 * replay of 27 November 2026 (`docs/multi-app/models.md`, `scripts/eval-models.mjs`). Left out:
 * the three whose terms say they train on prompts (`iceman-contributor-free`,
 * `muse-spark-1.2-contributor`, `muse-spark-1.3-contributor`), and five OpenCode Go did not serve
 * (`glm-5.2`, `longcat-2.0`, `longcat-2.5-free`, `mimo-v2.5`, `mimo-v2.5-pro`: `model_error` on every
 * request). Cheapest per request first.
 */
export const PI_MODEL_IDS: readonly string[] = [
    'beam-free', 'mimo-v2.6-flash', 'deepseek-v4.1-flash', 'gpt-6-luna', 'qwen3.8-flash', 'mimo-v2.6-pro',
    'glm-5.3-flash', 'hy3', 'minimax-m3.1-flash', 'gpt-5.6-luna', 'deepseek-v4-pro', 'hy4-preview',
    'qwen3.7-plus', 'minimax-m3', 'claude-haiku-5-5', 'step-5-preview', 'hy4', 'kimi-k2.7-code',
    'glm-5.3', 'qwen3.8-max', 'gemini-4-argon', 'kimi-k3.1-pro', 'grok-4.7', 'kimi-k3',
]

/** Claude Code's models, by the short word a request uses. */
export const CLAUDE_CODE_MODEL_IDS: Readonly<Record<string, string>> = {
    opus: 'claude-opus-5-5',
    sonnet: 'claude-sonnet-5-5',
    haiku: 'claude-haiku-5-5',
}

/** What a refusal suggests instead, for a thread on `harness`. */
export const modelsToPickText = (harness: HarnessKind) => harness === 'claude-code'
    ? 'Pick `opus`, `sonnet` or `haiku`, or leave the model out.'
    : 'Pick an OpenCode Go model, such as `deepseek-v4.1-flash` or `kimi-k3`, or leave the model out.'

const escapeForRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The model the word after the first `@<botSlug>` names, or `undefined` when it names none. */
export const parseModelChoice = (text: string, botSlug: string): ModelChoice | undefined => {
    const wordAfterMention = new RegExp(`(?:^|[^\\w-])@${escapeForRegex(botSlug)}\\s+([\\w.-]+)`, 'i').exec(text)?.[1]
    if (!wordAfterMention) return undefined
    const word = wordAfterMention.toLowerCase()
    // An own key only: `constructor` or `toString` would otherwise come from Object.prototype.
    if (Object.hasOwn(CLAUDE_CODE_MODEL_IDS, word)) return { harness: 'claude-code', provider: 'anthropic', modelId: CLAUDE_CODE_MODEL_IDS[word], word }
    if (PI_MODEL_IDS.includes(word)) return { harness: 'pi', provider: 'opencode-go', modelId: word, word }
    return undefined
}
