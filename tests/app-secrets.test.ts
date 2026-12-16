import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decryptAppSecret, encryptAppSecret } from '../src/github/app-secrets.ts'

// Checks of the App secret encryption (src/github/app-secrets.ts): what a stored value round-trips
// to, why the same plain text gives a different stored value each time, and which wrong inputs
// throw instead of returning garbage.

/** A fresh 32-byte key in base64, as `APP_SECRETS_KEY` holds it. */
const newKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))

test('a secret round-trips through encrypt and decrypt', async () => {
    const key = newKey()
    for (const plainText of ['', 'whsec_abc123', '-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----\n']) {
        assert.equal(await decryptAppSecret(await encryptAppSecret(plainText, key), key), plainText)
    }
})

test('the same text encrypted twice gives two different stored values', async () => {
    const key = newKey()
    const plainText = 'whsec_abc123'
    const first = await encryptAppSecret(plainText, key)
    const second = await encryptAppSecret(plainText, key)
    assert.notEqual(first, second)
    assert.equal(await decryptAppSecret(first, key), plainText)
    assert.equal(await decryptAppSecret(second, key), plainText)
})

test('a wrong key throws instead of returning garbage', async () => {
    const stored = await encryptAppSecret('whsec_abc123', newKey())
    await assert.rejects(decryptAppSecret(stored, newKey()))
})

test('a changed stored text throws', async () => {
    const key = newKey()
    const stored = await encryptAppSecret('whsec_abc123', key)
    const storedBytes = Uint8Array.from(atob(stored), (character) => character.charCodeAt(0))
    // Flip one bit of the ciphertext, past the 12-byte nonce: AES-GCM's check must refuse it.
    storedBytes[storedBytes.length - 1] ^= 1
    const changed = btoa(String.fromCharCode(...storedBytes))
    await assert.rejects(decryptAppSecret(changed, key))
})

test('a key that is not 32 bytes throws, on encrypt and on decrypt', async () => {
    const shortKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    const longKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(64))))
    const stored = await encryptAppSecret('whsec_abc123', newKey())
    for (const wrongKey of [shortKey, longKey, '']) {
        await assert.rejects(encryptAppSecret('whsec_abc123', wrongKey), /32 bytes/)
        await assert.rejects(decryptAppSecret(stored, wrongKey), /32 bytes/)
    }
})
