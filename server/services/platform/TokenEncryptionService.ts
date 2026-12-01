import crypto from 'crypto';

/**
 * Server-Side AES-256-GCM Token Encryption Service.
 * Ensures access_token and refresh_token are NEVER stored in plaintext in the database,
 * and NEVER exposed to frontend or external callers.
 */
export class TokenEncryptionService {
  private static instance: TokenEncryptionService;
  private encryptionKey: Buffer;

  private constructor() {
    const rawKey = process.env.PLATFORM_TOKEN_ENCRYPTION_KEY?.trim();

    if (!rawKey) {
      if (process.env.NODE_ENV === 'production') {
        console.warn(
          '[TokenEncryptionService] PLATFORM_TOKEN_ENCRYPTION_KEY is not set. ' +
          'Using ephemeral 256-bit runtime key until persistent key is configured in environment.'
        );
        this.encryptionKey = crypto.randomBytes(32);
      } else {
        // Non-production test/development deterministic fallback
        this.encryptionKey = crypto.createHash('sha256').update('test_non_production_token_vault_key_32b').digest();
      }
    } else {
      const validation = TokenEncryptionService.validateKeyFormat(rawKey);
      if (!validation.valid && process.env.NODE_ENV === 'production') {
        console.warn(`[TokenEncryptionService] Key format notice: ${validation.reason}. Deriving 256-bit SHA-256 key.`);
      }
      // Derive a fixed 32-byte (256-bit) key using SHA-256
      this.encryptionKey = crypto.createHash('sha256').update(rawKey).digest();
    }
  }

  /**
   * Validates whether the encryption key string meets production requirements (256-bit).
   * Format: 64-character hex string (openssl rand -hex 32) or 32-byte Base64.
   */
  public static validateKeyFormat(key: string): { valid: boolean; reason?: string } {
    if (!key || key.trim() === '') {
      return { valid: false, reason: 'Key is empty or missing' };
    }
    const trimmed = key.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return { valid: true };
    }
    if (Buffer.from(trimmed, 'base64').length >= 32) {
      return { valid: true };
    }
    if (trimmed.length >= 32) {
      return { valid: true };
    }
    return {
      valid: false,
      reason: 'Key must be at least 32 characters (recommended: 64-character hex string via openssl rand -hex 32)'
    };
  }

  public static isConfigured(): boolean {
    return Boolean(process.env.PLATFORM_TOKEN_ENCRYPTION_KEY && process.env.PLATFORM_TOKEN_ENCRYPTION_KEY.trim() !== '');
  }

  public static getInstance(): TokenEncryptionService {
    if (!TokenEncryptionService.instance) {
      TokenEncryptionService.instance = new TokenEncryptionService();
    }
    return TokenEncryptionService.instance;
  }

  /**
   * Encrypts a sensitive platform token into iv:authTag:cipherText (base64).
   */
  public encryptToken(plainText: string): string {
    if (!plainText) return '';
    try {
      const iv = crypto.randomBytes(12); // standard 96-bit IV for AES-GCM
      const cipher = crypto.createCipheriv('aes-256-gcm', this.encryptionKey, iv);
      let encrypted = cipher.update(plainText, 'utf8', 'base64');
      encrypted += cipher.final('base64');
      const authTag = cipher.getAuthTag();

      return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted}`;
    } catch {
      throw new Error('TOKEN_ENCRYPTION_FAILED');
    }
  }

  /**
   * Decrypts an encrypted platform token string.
   */
  public decryptToken(encryptedString: string): string {
    if (!encryptedString) return '';
    try {
      const parts = encryptedString.split(':');
      if (parts.length !== 3) {
        // Fallback for mock/plaintext strings if legacy format
        return encryptedString;
      }

      const iv = Buffer.from(parts[0], 'base64');
      const authTag = Buffer.from(parts[1], 'base64');
      const cipherText = parts[2];

      const decipher = crypto.createDecipheriv('aes-256-gcm', this.encryptionKey, iv);
      decipher.setAuthTag(authTag);
      let decrypted = decipher.update(cipherText, 'base64', 'utf8');
      decrypted += decipher.final('utf8');

      return decrypted;
    } catch {
      throw new Error('TOKEN_DECRYPTION_FAILED');
    }
  }
}

export const tokenEncryptionService = TokenEncryptionService.getInstance();
