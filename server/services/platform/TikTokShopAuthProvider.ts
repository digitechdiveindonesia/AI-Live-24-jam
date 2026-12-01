import crypto from 'crypto';
import {
  PlatformType,
  PlatformAuthResult,
  PlatformCapabilityStatus,
  PlatformConnectionStatus,
  HttpFetchFn
} from './PlatformTypes';
import { platformConfigService } from './PlatformConfigService';
import { platformConnectionRepository } from '../../repositories/PlatformConnectionRepository';
import { oAuthStateService } from './OAuthStateService';
import { tiktokTokenService } from './TikTokTokenService';
import { db } from '../../db';

export interface TikTokTokenResponse {
  code: number;
  message: string;
  data?: {
    access_token: string;
    refresh_token: string;
    access_token_expire_in: number;
    refresh_token_expire_in: number;
    open_id: string;
    seller_name: string;
    seller_base_region?: string;
    user_type?: number;
    scope?: string[];
  };
}

export interface TikTokAuthorizedShopItem {
  id: string;
  cipher?: string;
  name: string;
  region: string;
  seller_type?: string;
}

export interface TikTokAuthorizedShopsResponse {
  code: number;
  message: string;
  request_id?: string;
  data?: {
    shops?: TikTokAuthorizedShopItem[];
  };
}

export class TikTokShopAuthProvider {
  private static instance: TikTokShopAuthProvider;

  // Endpoint URLs (official TikTok Shop Partner Open API model)
  private readonly authorizeEndpoint = 'https://services.tiktokshops.com/open/authorize';
  private readonly tokenGetEndpoint = 'https://auth.tiktok-shops.com/api/v2/token/get';
  private readonly tokenRefreshEndpoint = 'https://auth.tiktok-shops.com/api/v2/token/refresh';
  private readonly shopVerifyEndpoint = 'https://open-api.tiktokglobalshop.com/authorization/202309/shops';

  // Concurrent Refresh Lock to prevent duplicate simultaneous token refreshes
  private activeRefreshPromise: Promise<{ success: boolean; error?: string }> | null = null;

  // Injectable fetch function for unit tests & network abstraction
  private fetchFn: HttpFetchFn = globalThis.fetch;

  private constructor() {}

  public static getInstance(): TikTokShopAuthProvider {
    if (!TikTokShopAuthProvider.instance) {
      TikTokShopAuthProvider.instance = new TikTokShopAuthProvider();
    }
    return TikTokShopAuthProvider.instance;
  }

  public setFetchFn(fn: HttpFetchFn): void {
    this.fetchFn = fn;
  }

  public resetFetchFn(): void {
    this.fetchFn = globalThis.fetch;
  }

  /**
   * Generates official TikTok Shop Partner Open API HMAC-SHA256 signature.
   * Path + sorted query parameters + body + app_secret.
   */
  public generateApiSignature(
    path: string,
    params: Record<string, string | number>,
    appSecret: string,
    body: string = ''
  ): string {
    const sortedKeys = Object.keys(params)
      .filter((k) => k !== 'sign' && k !== 'access_token')
      .sort();

    let signStr = appSecret + path;
    for (const key of sortedKeys) {
      signStr += `${key}${params[key]}`;
    }
    signStr += body + appSecret;

    return crypto.createHmac('sha256', appSecret).update(signStr).digest('hex');
  }

  /**
   * Generates official TikTok Shop Partner Center authorization URL with OAuth state.
   * - Enforces presence of TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET.
   * - Uses configured absolute TIKTOK_REDIRECT_URI.
   * - Prevents arbitrary user-supplied redirect URIs in production.
   * - Never falls back to localhost or simulated keys in production.
   */
  public async getAuthorizationUrl(customState?: string, customRedirectUri?: string): Promise<string> {
    const creds = platformConfigService.getInternalCredentials('TIKTOK');
    const isProd = platformConfigService.getEnvironment() === 'PRODUCTION';

    if (!creds?.clientKey || !creds?.clientSecret) {
      throw new Error(
        'CONFIGURATION_ERROR: TikTok Shop OAuth credentials (TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET) are not configured. ' +
        'Configure partner credentials in environment before generating authorization URL.'
      );
    }

    let redirectUri: string | undefined;
    if (isProd) {
      if (customRedirectUri && customRedirectUri !== creds.redirectUri) {
        throw new Error('SECURITY_ERROR: Arbitrary user-supplied redirect_uri is forbidden in production.');
      }
      redirectUri = creds.redirectUri;
    } else {
      redirectUri = customRedirectUri || creds.redirectUri;
    }

    if (!redirectUri || redirectUri.trim() === '') {
      throw new Error(
        'CONFIGURATION_ERROR: TIKTOK_REDIRECT_URI is required and must be an absolute HTTPS URL ' +
        'matching the Redirect URL registered in TikTok Shop Partner Center.'
      );
    }

    const validation = platformConfigService.validateRedirectUri('TIKTOK', redirectUri);
    if (!validation.valid) {
      throw new Error(`CONFIGURATION_ERROR: Invalid Redirect URI: ${validation.reason}`);
    }

    const state = customState || oAuthStateService.generateState('TIKTOK');

    const url = new URL(this.authorizeEndpoint);
    url.searchParams.set('app_key', creds.clientKey);
    url.searchParams.set('state', state);
    url.searchParams.set('redirect_uri', redirectUri);

    db.logAudit(
      'PLATFORM_AUTH_STARTED',
      'OPERATOR',
      `TikTok Shop authorization URL generated (app_key: ${creds.clientKey.substring(0, 4)}***)`
    );

    return url.toString();
  }

  /**
   * Handles the redirect callback from TikTok Shop.
   * Validates state, exchanges authorization code for tokens, resolves actual authorized shop,
   * stores tokens encrypted server-side, and updates connection state.
   */
  public async handleCallback(code: string, state: string): Promise<PlatformAuthResult> {
    // 1. Validate and consume OAuth state (Replay & CSRF Protection)
    const stateValidation = oAuthStateService.validateAndConsumeState(state, 'TIKTOK');
    if (!stateValidation.valid) {
      await platformConnectionRepository.updateStatus('TIKTOK', 'REQUIRES_REAUTH', `State validation failed: ${stateValidation.reason}`);
      return {
        success: false,
        message: `OAuth state validation failed: ${stateValidation.reason}`
      };
    }

    if (!code || code.trim() === '') {
      await platformConnectionRepository.updateStatus('TIKTOK', 'ERROR', 'Missing authorization code');
      return {
        success: false,
        message: 'Missing authorization code in callback'
      };
    }

    try {
      // 2. Exchange authorization code for access and refresh tokens
      const tokenData = await this.exchangeAuthorizationCode(code);

      // 3. Resolve the actual authorized shop using official TikTok Shop Open API
      const shopResult = await this.fetchAuthorizedShops(tokenData.accessToken);

      // 4. Evaluate granted capabilities based on scopes
      const capabilities = this.getCapabilities(tokenData.scopes);

      const scopesSet = new Set(tokenData.scopes);
      const hasBasicScopes = scopesSet.has('seller.shop.read') || scopesSet.has('seller.info.read');

      const finalShopId = shopResult.success ? shopResult.shopId! : undefined;
      const finalShopName = shopResult.success ? shopResult.shopName! : tokenData.sellerName;
      const finalShopCipher = shopResult.success ? shopResult.shopCipher : null;

      // 5. Store tokens securely encrypted server-side
      tiktokTokenService.storeTokens({
        accessToken: tokenData.accessToken,
        refreshToken: tokenData.refreshToken,
        expiresInSec: tokenData.expiresIn,
        openId: tokenData.openId,
        sellerName: finalShopName,
        shopId: finalShopId,
        scopes: tokenData.scopes
      });

      await platformConnectionRepository.updateTokens(
        'TIKTOK',
        tokenData.accessToken,
        tokenData.refreshToken,
        tokenData.expiresIn
      );

      // 6. Determine connection status: Only CONNECTED if shop lookup and basic scopes succeed
      let connectionStatus: PlatformConnectionStatus = 'CONNECTED';
      let statusError: string | null = null;

      if (!shopResult.success) {
        connectionStatus = 'DEGRADED';
        statusError = `Authorized shop lookup incomplete: ${shopResult.error}`;
      } else if (!hasBasicScopes) {
        connectionStatus = 'DEGRADED';
        statusError = 'Missing required seller scopes: seller.shop.read or seller.info.read';
      }

      await platformConnectionRepository.upsert({
        platform: 'TIKTOK',
        external_account_id: tokenData.openId,
        external_shop_id: finalShopId || null,
        display_name: finalShopName,
        region: shopResult.region || 'ID',
        scopes: tokenData.scopes,
        capabilities,
        status: connectionStatus,
        last_error: statusError,
        shop_cipher: finalShopCipher,
        metadata: {
          shop_cipher: finalShopCipher,
          all_shops_count: shopResult.allShops?.length || 0,
          verified_at: new Date().toISOString()
        },
        last_verified_at: new Date().toISOString()
      });

      db.logAudit(
        connectionStatus === 'CONNECTED' ? 'PLATFORM_AUTH_SUCCEEDED' : 'PLATFORM_AUTH_DEGRADED',
        'SYSTEM',
        `TikTok Shop seller ${tokenData.openId} authenticated (Status: ${connectionStatus})`
      );

      return {
        success: connectionStatus === 'CONNECTED',
        accountId: tokenData.openId,
        shopId: finalShopId,
        message: connectionStatus === 'CONNECTED'
          ? `Successfully authenticated and verified TikTok Shop: ${finalShopName} (Shop ID: ${finalShopId})`
          : `Authenticated with warnings: ${statusError}`
      };
    } catch (err: any) {
      await platformConnectionRepository.updateStatus('TIKTOK', 'ERROR', err.message);
      db.logAudit('PLATFORM_AUTH_FAILED', 'SYSTEM', `TikTok Shop authentication failed: ${err.message}`);
      return {
        success: false,
        message: `Token exchange failed: ${err.message}`
      };
    }
  }

  /**
   * Exchanges an authorization code for access and refresh tokens via TikTok Shop Token API.
   */
  public async exchangeAuthorizationCode(code: string): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    openId: string;
    sellerName: string;
    scopes: string[];
  }> {
    const creds = platformConfigService.getInternalCredentials('TIKTOK');
    const isProd = platformConfigService.getEnvironment() === 'PRODUCTION';

    if (!creds?.clientKey || !creds?.clientSecret) {
      throw new Error(
        'CONFIGURATION_ERROR: TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are required for real OAuth token exchange.'
      );
    }

    if (isProd && (code.startsWith('mock_') || code.startsWith('sim_'))) {
      throw new Error('SECURITY_ERROR: Mock authorization codes are strictly forbidden in production.');
    }

    const url = new URL(this.tokenGetEndpoint);
    url.searchParams.set('app_key', creds.clientKey);
    url.searchParams.set('app_secret', creds.clientSecret);
    url.searchParams.set('auth_code', code);
    url.searchParams.set('grant_type', 'authorized_code');

    const res = await this.fetchFn(url.toString(), { method: 'GET' });

    if (res.status === 429) {
      throw new Error('TIKTOK_RATE_LIMITED: Token exchange rate limit exceeded by TikTok API. Please retry later.');
    }

    if (!res.ok) {
      throw new Error(`HTTP_${res.status}: Failed to reach TikTok token service`);
    }

    const data: TikTokTokenResponse = await res.json();
    if (data.code !== 0 || !data.data) {
      throw new Error(data.message || `Token exchange returned error code ${data.code}`);
    }

    return {
      accessToken: data.data.access_token,
      refreshToken: data.data.refresh_token,
      expiresIn: data.data.access_token_expire_in || 86400,
      openId: data.data.open_id || 'unknown_seller',
      sellerName: data.data.seller_name || 'TikTok Shop Seller',
      scopes: data.data.scope || []
    };
  }

  /**
   * Calls the official TikTok Shop API endpoint to retrieve the seller's authorized shops.
   * Endpoint: GET https://open-api.tiktokglobalshop.com/authorization/202309/shops
   */
  public async fetchAuthorizedShops(accessToken: string): Promise<{
    success: boolean;
    shopId?: string;
    shopCipher?: string;
    shopName?: string;
    region?: string;
    error?: string;
    allShops?: TikTokAuthorizedShopItem[];
  }> {
    const creds = platformConfigService.getInternalCredentials('TIKTOK');
    if (!creds?.clientKey || !creds?.clientSecret) {
      return { success: false, error: 'MISSING_CREDENTIALS: Cannot verify shops without TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET' };
    }

    const path = '/authorization/202309/shops';
    const timestamp = Math.floor(Date.now() / 1000);
    const params: Record<string, string | number> = {
      app_key: creds.clientKey,
      timestamp
    };
    const sign = this.generateApiSignature(path, params, creds.clientSecret);

    const url = new URL(this.shopVerifyEndpoint);
    url.searchParams.set('app_key', creds.clientKey);
    url.searchParams.set('timestamp', String(timestamp));
    url.searchParams.set('sign', sign);

    try {
      const res = await this.fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          'x-tts-access-token': accessToken,
          'Content-Type': 'application/json'
        }
      });

      if (!res.ok) {
        return {
          success: false,
          error: `HTTP_${res.status}: Failed to reach TikTok authorized shops API`
        };
      }

      const body: TikTokAuthorizedShopsResponse = await res.json();
      if (body.code !== 0 || !body.data) {
        return {
          success: false,
          error: body.message || `API error code ${body.code} during authorized shops lookup`
        };
      }

      const shops = body.data.shops || [];
      if (!Array.isArray(shops) || shops.length === 0) {
        return {
          success: false,
          error: 'NO_AUTHORIZED_SHOPS: Seller authorized the application but no active TikTok Shop was returned.'
        };
      }

      const primaryShop = shops[0];
      const shopId = String(primaryShop.id || '');
      const shopCipher = primaryShop.cipher || '';
      const shopName = primaryShop.name || 'TikTok Shop';
      const region = primaryShop.region || 'ID';

      if (!shopId) {
        return {
          success: false,
          error: 'INVALID_SHOP_DATA: Shop response missing shop identifier'
        };
      }

      return {
        success: true,
        shopId,
        shopCipher,
        shopName,
        region,
        allShops: shops
      };
    } catch (err: any) {
      return {
        success: false,
        error: `NETWORK_ERROR: ${err.message}`
      };
    }
  }

  /**
   * Refreshes the access token using the stored refresh token.
   * Concurrent Refresh Lock prevents race conditions.
   */
  public async refreshAccessToken(): Promise<{ success: boolean; error?: string }> {
    if (this.activeRefreshPromise) {
      return this.activeRefreshPromise;
    }

    this.activeRefreshPromise = this.executeTokenRefresh()
      .finally(() => {
        this.activeRefreshPromise = null;
      });

    return this.activeRefreshPromise;
  }

  private async executeTokenRefresh(): Promise<{ success: boolean; error?: string }> {
    await platformConnectionRepository.updateStatus('TIKTOK', 'REFRESHING');

    const creds = platformConfigService.getInternalCredentials('TIKTOK');
    if (!creds?.clientKey || !creds?.clientSecret) {
      await platformConnectionRepository.updateStatus('TIKTOK', 'NOT_CONFIGURED', 'Missing client credentials for refresh');
      return { success: false, error: 'MISSING_CONFIG' };
    }

    const stored = await platformConnectionRepository.getDecryptedTokens('TIKTOK');
    const refreshToken = stored.refreshToken;

    if (!refreshToken) {
      await platformConnectionRepository.updateStatus('TIKTOK', 'REQUIRES_REAUTH', 'Missing refresh token');
      db.logAudit(
        'PLATFORM_TOKEN_REFRESH_FAILED',
        'SYSTEM',
        'TikTok token refresh aborted: No refresh token available'
      );
      return { success: false, error: 'NO_REFRESH_TOKEN' };
    }

    try {
      const url = new URL(this.tokenRefreshEndpoint);
      url.searchParams.set('app_key', creds.clientKey);
      url.searchParams.set('app_secret', creds.clientSecret);
      url.searchParams.set('refresh_token', refreshToken);
      url.searchParams.set('grant_type', 'refresh_token');

      const res = await this.fetchFn(url.toString(), { method: 'GET' });
      if (res.status === 429) {
        throw new Error('TIKTOK_RATE_LIMITED: Token refresh rate limit exceeded');
      }
      if (!res.ok) {
        throw new Error(`HTTP_${res.status}: Refresh request failed`);
      }

      const data: TikTokTokenResponse = await res.json();
      if (data.code !== 0 || !data.data) {
        throw new Error(data.message || `Refresh failed with error code ${data.code}`);
      }

      const newAccess = data.data.access_token;
      const newRefresh = data.data.refresh_token;
      const expiresIn = data.data.access_token_expire_in || 86400;

      tiktokTokenService.storeTokens({
        accessToken: newAccess,
        refreshToken: newRefresh,
        expiresInSec: expiresIn
      });

      await platformConnectionRepository.updateTokens('TIKTOK', newAccess, newRefresh, expiresIn);
      await platformConnectionRepository.updateStatus('TIKTOK', 'CONNECTED');

      db.logAudit('PLATFORM_TOKEN_REFRESHED', 'SYSTEM', 'TikTok token refreshed successfully');
      return { success: true };
    } catch (err: any) {
      await platformConnectionRepository.updateStatus('TIKTOK', 'REQUIRES_REAUTH', err.message);
      db.logAudit(
        'PLATFORM_TOKEN_REFRESH_FAILED',
        'SYSTEM',
        `TikTok token refresh failed: ${err.message}`
      );
      return { success: false, error: err.message };
    }
  }

  /**
   * Revokes credentials and marks connection as DISCONNECTED.
   */
  public async revokeConnection(): Promise<boolean> {
    tiktokTokenService.invalidateToken('Operator revoked TikTok Shop connection');
    await platformConnectionRepository.revoke('TIKTOK');
    db.logAudit('PLATFORM_DISCONNECTED', 'OPERATOR', 'TikTok Shop connection revoked');
    return true;
  }

  /**
   * Verifies live connection health, token expiration, and reachability.
   * Executes real authenticated shop lookup before marking CONNECTED.
   */
  public async verifyConnection(): Promise<{
    healthy: boolean;
    status: string;
    details: string;
    capabilities: Record<string, PlatformCapabilityStatus>;
  }> {
    const conn = await platformConnectionRepository.getByPlatform('TIKTOK');
    const isConfigured = platformConfigService.isConfigured('TIKTOK');

    if (!isConfigured) {
      await platformConnectionRepository.updateStatus('TIKTOK', 'NOT_CONFIGURED');
      return {
        healthy: false,
        status: 'NOT_CONFIGURED',
        details: 'TikTok Shop developer credentials not configured',
        capabilities: this.getCapabilities([])
      };
    }

    const tokens = await platformConnectionRepository.getDecryptedTokens('TIKTOK');
    if (!tokens.accessToken) {
      await platformConnectionRepository.updateStatus('TIKTOK', 'AUTHORIZATION_REQUIRED');
      return {
        healthy: false,
        status: 'AUTHORIZATION_REQUIRED',
        details: 'No access token available. Authorization required.',
        capabilities: this.getCapabilities([])
      };
    }

    // Check expiration and proactively refresh if expired
    if (conn?.access_token_expires_at && new Date(conn.access_token_expires_at).getTime() < Date.now()) {
      await platformConnectionRepository.updateStatus('TIKTOK', 'TOKEN_EXPIRING');
      const refreshResult = await this.refreshAccessToken();
      if (!refreshResult.success) {
        return {
          healthy: false,
          status: 'REQUIRES_REAUTH',
          details: 'Token expired and refresh failed. Re-authorization required.',
          capabilities: this.getCapabilities([])
        };
      }
    }

    // Live verification with official authorized shops endpoint
    const currentTokens = await platformConnectionRepository.getDecryptedTokens('TIKTOK');
    const shopVerification = await this.fetchAuthorizedShops(currentTokens.accessToken!);

    const caps = this.getCapabilities(conn?.scopes || []);

    if (!shopVerification.success) {
      await platformConnectionRepository.updateStatus('TIKTOK', 'DEGRADED', shopVerification.error);
      return {
        healthy: false,
        status: 'DEGRADED',
        details: `Shop verification failed: ${shopVerification.error}`,
        capabilities: caps
      };
    }

    // Persist verified shop data
    await platformConnectionRepository.upsert({
      platform: 'TIKTOK',
      status: 'CONNECTED',
      external_shop_id: shopVerification.shopId,
      display_name: shopVerification.shopName,
      shop_cipher: shopVerification.shopCipher,
      capabilities: caps,
      last_verified_at: new Date().toISOString(),
      last_error: null
    });

    db.logAudit('PLATFORM_VERIFICATION_SUCCEEDED', 'SYSTEM', `TikTok Shop verified: ${shopVerification.shopName}`);

    return {
      healthy: true,
      status: 'CONNECTED',
      details: `TikTok Shop connection verified and active for ${shopVerification.shopName} (ID: ${shopVerification.shopId})`,
      capabilities: caps
    };
  }

  public getGrantedScopes(): string[] {
    return tiktokTokenService.getAuthorizedScopes();
  }

  /**
   * Maps granted scopes to explicit capability statuses.
   * Strict Rule: LIVE streaming, comment ingestion, and chat replies are marked as
   * REQUIRES_APPROVAL unless official permissions and webhooks are verified.
   */
  public getCapabilities(grantedScopes: string[] = []): Record<string, PlatformCapabilityStatus> {
    const scopes = new Set(grantedScopes);
    const hasShop = scopes.has('seller.shop.read') || scopes.has('seller.info.read');
    const hasProductRead = scopes.has('product.read');
    const hasProductWrite = scopes.has('product.write');
    const hasOrderRead = scopes.has('order.read');
    const hasInventoryRead = scopes.has('inventory.read') || scopes.has('product.read');
    const hasInventoryWrite = scopes.has('inventory.write') || scopes.has('product.write');

    return {
      PRODUCT_READ: hasProductRead ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      PRODUCT_WRITE: hasProductWrite ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      INVENTORY_READ: hasInventoryRead ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      INVENTORY_WRITE: hasInventoryWrite ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      ORDER_READ: hasOrderRead ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      ORDER_WRITE: scopes.has('order.write') ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      PROMOTION_READ: scopes.has('promotion.read') ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      PROMOTION_WRITE: scopes.has('promotion.write') ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      // Strict rule: Do not claim TikTok LIVE streaming or chat writing works without verified partner approval
      CHAT_READ: scopes.has('im.chat.read') ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      CHAT_WRITE: 'REQUIRES_APPROVAL',
      LIVE_READ: 'REQUIRES_APPROVAL',
      LIVE_CREATE: 'REQUIRES_APPROVAL',
      LIVE_CONTROL: 'REQUIRES_APPROVAL',
      WEBHOOKS: scopes.has('webhook.manage') ? 'SUPPORTED' : 'REQUIRES_APPROVAL',
      AFFILIATE: 'NOT_CONFIGURED',
      OTHER: hasShop ? 'SUPPORTED' : 'REQUIRES_APPROVAL'
    };
  }
}

export const tikTokShopAuthProvider = TikTokShopAuthProvider.getInstance();
