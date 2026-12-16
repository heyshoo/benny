// Encrypts and decrypts the secrets kept in D1 for each GitHub App (private keys, webhook secrets,
// per-App variables), with AES-GCM and the key in the Worker secret `APP_SECRETS_KEY`. Used by the
// Worker (`apps.ts`) and by the Node scripts that add Apps, so it imports nothing from Cloudflare.

/** Bytes of the random nonce stored in front of each ciphertext. */
const NONCE_BYTES = 12

const importKey = (keyBase64: string) => {
    const keyBytes = Uint8Array.from(atob(keyBase64), (character) => character.charCodeAt(0))
    if (keyBytes.length !== 32) throw new Error(`APP_SECRETS_KEY must be 32 bytes in base64; it is ${keyBytes.length}`)
    return crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

/** The stored form: base64 of the nonce followed by the ciphertext. */
export const encryptAppSecret = async (plainText: string, keyBase64: string): Promise<string> => {
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
    const cipherText = new Uint8Array(await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: nonce }, await importKey(keyBase64), new TextEncoder().encode(plainText),
    ))
    const stored = new Uint8Array(NONCE_BYTES + cipherText.length)
    stored.set(nonce)
    stored.set(cipherText, NONCE_BYTES)
    return toBase64(stored)
}

/** Throws when the key is wrong or the stored text was changed: AES-GCM checks both. */
export const decryptAppSecret = async (stored: string, keyBase64: string): Promise<string> => {
    const storedBytes = Uint8Array.from(atob(stored), (character) => character.charCodeAt(0))
    const plainBytes = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: storedBytes.slice(0, NONCE_BYTES) }, await importKey(keyBase64), storedBytes.slice(NONCE_BYTES),
    )
    return new TextDecoder().decode(plainBytes)
}
