/**
 * Criptografia AES-256-GCM para certificados (porta de backend/src/utils/crypto.ts).
 *
 * Diferenças do Express (necessárias no Workers):
 * - `node:crypto` via nodejs_compat (mesmo runtime de worker/src/routes/sales.ts).
 * - A KEY NÃO pode ser resolvida no top-level do módulo: aqui `env` é um Proxy
 *   que lança erro antes de initEnv() rodar no primeiro request. A chave é
 *   resolvida lazily na 1ª chamada e cacheada por isolate — mesmo fallback
 *   ('00'.repeat(32)) e mesma mensagem de erro do original.
 * - Lógica de encrypt/decrypt: idêntica byte a byte ao backend.
 */
import crypto from 'node:crypto';
import { getEnv } from '../config/env';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16; // For AES, this is always 16
const AUTH_TAG_LENGTH = 16;

let cachedKey: Buffer | null = null;

const getKey = (): Buffer => {
    if (cachedKey) return cachedKey;
    const keyHex = getEnv().CERTIFICATE_ENCRYPTION_KEY || '00'.repeat(32);
    const key = Buffer.from(keyHex, 'hex');
    if (key.length !== 32) {
        throw new Error('Invalid CERTIFICATE_ENCRYPTION_KEY length. Must be a 32-byte hex string.');
    }
    cachedKey = key;
    return key;
};

/**
 * Encrypts a plaintext string using AES-256-GCM.
 * @param text The plaintext to encrypt.
 * @returns A base64 encoded string containing the iv, auth tag, and encrypted text.
 */
export const encrypt = (text: string): string => {
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    // Combine iv, authTag, and encrypted data into a single buffer
    const combined = Buffer.concat([iv, authTag, encrypted]);

    return combined.toString('base64');
};

/**
 * Decrypts an AES-256-GCM encrypted string.
 * @param encryptedText The base64 encoded string from the encrypt function.
 * @returns The decrypted plaintext string.
 */
export const decrypt = (encryptedText: string): string => {
    try {
        const combined = Buffer.from(encryptedText, 'base64');

        const iv = combined.slice(0, IV_LENGTH);
        const authTag = combined.slice(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
        const encrypted = combined.slice(IV_LENGTH + AUTH_TAG_LENGTH);

        const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
        decipher.setAuthTag(authTag);

        const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);

        return decrypted.toString('utf8');
    } catch (error) {
        console.error("Decryption failed:", error);
        // It's generally safer to return a generic error than the specific crypto error
        throw new Error("Failed to decrypt data. The data may be corrupt or the key may be incorrect.");
    }
};
