import { PlatformType, PlatformConfig } from './PlatformTypes';

export interface InternalPlatformCredentials {
  platform: PlatformType;
  clientKey?: string;
  clientSecret?: string;
  redirectUri?: string;
  partnerId?: string;
  partnerKey?: string;
  environment: 'DEVELOPMENT' | 'STAGING' | 'PRODUCTION';
}

export class PlatformConfigService {
  private static instance: PlatformConfigService;

  // In-memory test/runtime override store for configuration
  private configOverrides: Map<string, string> = new Map();

  private constructor() {}

  public static getInstance(): PlatformConfigService {
    if (!PlatformConfigService.instance) {
      PlatformConfigService.instance = new PlatformConfigService();
    }
    return PlatformConfigService.instance;
  }

  public getEnvironment(): 'DEVELOPMENT' | 'STAGING' | 'PRODUCTION' {
    const env = (this.getEnvValue('PLATFORM_ENV') || this.getEnvValue('NODE_ENV') || 'DEVELOPMENT').toUpperCase();
    if (env.includes('PROD')) return 'PRODUCTION';
    if (env.includes('STAG')) return 'STAGING';
    return 'DEVELOPMENT';
  }

  private getEnvValue(key: string): string | undefined {
    return this.configOverrides.get(key) || process.env[key];
  }

  public getEffectiveRedirectUri(platform: PlatformType): string | undefined {
    const explicit = this.getEnvValue(platform === 'TIKTOK' ? 'TIKTOK_REDIRECT_URI' : 'SHOPEE_REDIRECT_URI')?.trim();
    if (explicit) return explicit;
    const appUrl = (process.env.APP_URL || process.env.PUBLIC_APP_URL || '').trim().replace(/\/$/, '');
    if (appUrl) {
      return `${appUrl}${platform === 'TIKTOK' ? '/api/platforms/tiktok-shop/callback' : '/api/platforms/shopee/callback'}`;
    }
    return undefined;
  }

  public isConfigured(platform: PlatformType): boolean {
    if (platform === 'TIKTOK') {
      return Boolean(this.getEnvValue('TIKTOK_CLIENT_KEY')?.trim() && this.getEnvValue('TIKTOK_CLIENT_SECRET')?.trim());
    }
    if (platform === 'SHOPEE') {
      return Boolean(this.getEnvValue('SHOPEE_PARTNER_ID')?.trim() && this.getEnvValue('SHOPEE_PARTNER_KEY')?.trim());
    }
    return false;
  }

  public getMissingFields(platform: PlatformType): string[] {
    const missing: string[] = [];
    if (platform === 'TIKTOK') {
      if (!this.getEnvValue('TIKTOK_CLIENT_KEY')?.trim()) missing.push('TIKTOK_CLIENT_KEY');
      if (!this.getEnvValue('TIKTOK_CLIENT_SECRET')?.trim()) missing.push('TIKTOK_CLIENT_SECRET');
      if (!this.getEffectiveRedirectUri('TIKTOK')?.trim()) missing.push('TIKTOK_REDIRECT_URI');
    } else if (platform === 'SHOPEE') {
      if (!this.getEnvValue('SHOPEE_PARTNER_ID')?.trim()) missing.push('SHOPEE_PARTNER_ID');
      if (!this.getEnvValue('SHOPEE_PARTNER_KEY')?.trim()) missing.push('SHOPEE_PARTNER_KEY');
    }
    return missing;
  }

  /**
   * Validates whether an absolute Redirect URI matches security standards and official paths.
   */
  public validateRedirectUri(platform: PlatformType, uri?: string): { valid: boolean; reason?: string; uri?: string } {
    if (!uri || uri.trim() === '') {
      return { valid: false, reason: 'Redirect URI is missing or empty' };
    }
    const trimmed = uri.trim();
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { valid: false, reason: 'Redirect URI must have http: or https: protocol' };
      }
      if (this.getEnvironment() === 'PRODUCTION') {
        if (parsed.protocol !== 'https:') {
          return { valid: false, reason: 'Production Redirect URI must use HTTPS protocol' };
        }
        if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
          return { valid: false, reason: 'Localhost redirect URI is strictly forbidden in production' };
        }
      }
      if (platform === 'TIKTOK') {
        const allowedPaths = ['/api/platforms/tiktok-shop/callback', '/api/tiktok-shop/callback'];
        if (!allowedPaths.includes(parsed.pathname)) {
          return {
            valid: false,
            reason: `Redirect URI path must be /api/platforms/tiktok-shop/callback or /api/tiktok-shop/callback, got: ${parsed.pathname}`
          };
        }
      }
      return { valid: true, uri: trimmed };
    } catch {
      return { valid: false, reason: 'Invalid absolute URL format' };
    }
  }

  /**
   * Safe public configuration metadata.
   * NEVER returns client secrets or partner keys.
   */
  public getSafeConfig(platform: PlatformType): PlatformConfig {
    const missing = this.getMissingFields(platform);
    const redirectUri =
      this.getEffectiveRedirectUri(platform) ||
      (platform === 'TIKTOK' ? '/api/platforms/tiktok-shop/callback' : '/api/platforms/shopee/callback');

    return {
      platform,
      environment: this.getEnvironment(),
      configured: missing.length === 0,
      missingFields: missing,
      redirectUri
    };
  }

  public getAllSafeConfigs(): Record<PlatformType, PlatformConfig> {
    return {
      TIKTOK: this.getSafeConfig('TIKTOK'),
      SHOPEE: this.getSafeConfig('SHOPEE'),
      OTHER: this.getSafeConfig('OTHER')
    };
  }

  /**
   * Strictly internal credential accessor.
   * Must never be returned over HTTP or logged.
   */
  public getInternalCredentials(platform: PlatformType): InternalPlatformCredentials | null {
    if (platform === 'TIKTOK') {
      const clientKey = this.getEnvValue('TIKTOK_CLIENT_KEY')?.trim();
      const clientSecret = this.getEnvValue('TIKTOK_CLIENT_SECRET')?.trim();
      if (!clientKey || !clientSecret) {
        return null;
      }
      return {
        platform: 'TIKTOK',
        clientKey,
        clientSecret,
        redirectUri: this.getEffectiveRedirectUri('TIKTOK'),
        environment: this.getEnvironment()
      };
    }

    if (platform === 'SHOPEE') {
      const partnerId = this.getEnvValue('SHOPEE_PARTNER_ID')?.trim();
      const partnerKey = this.getEnvValue('SHOPEE_PARTNER_KEY')?.trim();
      if (!partnerId || !partnerKey) {
        return null;
      }
      return {
        platform: 'SHOPEE',
        partnerId,
        partnerKey,
        redirectUri: this.getEffectiveRedirectUri('SHOPEE'),
        environment: this.getEnvironment()
      };
    }

    return null;
  }

  /**
   * Sets temporary test/runtime config override (e.g. for testing real auth flows or sandbox).
   */
  public setConfigOverride(key: string, value: string): void {
    this.configOverrides.set(key, value);
  }

  public clearOverrides(): void {
    this.configOverrides.clear();
  }
}

export const platformConfigService = PlatformConfigService.getInstance();
