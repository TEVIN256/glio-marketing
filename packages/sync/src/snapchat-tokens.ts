import type { SecretStore } from "./secrets.ts";

/** What a platform's refresh call returns (Snapchat, Google). */
export interface RefreshedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number | null;
}

/** Secret references holding a Snapchat REFRESH token (newSecretRef("snapchat")). */
export function isSnapchatRef(ref: string): boolean {
  return ref.startsWith("vault:glio/snapchat/");
}

/** Secret references holding a Google Ads REFRESH token (newSecretRef("google_ads")). */
export function isGoogleAdsRef(ref: string): boolean {
  return ref.startsWith("vault:glio/google_ads/");
}

/**
 * A SecretStore for the sync: for Snapchat references it returns a fresh ACCESS token (Snap's access
 * tokens last ~1 hour), minted from the refresh token kept in the inner store; if Snap returns a new
 * refresh token it replaces the stored one. Other references pass through unchanged, so runSync and
 * reconcile work the same for every platform. Access tokens are kept in memory only, for at most
 * 50 minutes, and never written anywhere.
 */
export class SnapchatAccessTokenStore implements SecretStore {
  private readonly cache = new Map<string, { token: string; until: number }>();

  constructor(
    private readonly inner: SecretStore,
    private readonly refresh: (refreshToken: string) => Promise<RefreshedTokens>,
    private readonly now: () => number = Date.now,
    /** Which references hold refresh tokens (default: Snapchat's). */
    private readonly holdsRefreshToken: (ref: string) => boolean = isSnapchatRef,
  ) {}

  async get(ref: string): Promise<string> {
    if (!this.holdsRefreshToken(ref)) return this.inner.get(ref);
    const hit = this.cache.get(ref);
    if (hit && hit.until > this.now()) return hit.token;
    const refreshToken = await this.inner.get(ref);
    const t = await this.refresh(refreshToken);
    if (t.refreshToken && t.refreshToken !== refreshToken) await this.inner.put(ref, t.refreshToken);
    const ttl = Math.min(50 * 60, Math.max(60, (t.expiresIn ?? 3600) - 600)) * 1000;
    this.cache.set(ref, { token: t.accessToken, until: this.now() + ttl });
    return t.accessToken;
  }

  put(ref: string, value: string): Promise<void> {
    this.cache.delete(ref);
    return this.inner.put(ref, value);
  }

  async delete(ref: string): Promise<void> {
    this.cache.delete(ref);
    await this.inner.delete?.(ref);
  }
}

/** The same for Google Ads: one-hour access tokens minted from the stored refresh token (ADR-048). */
export class GoogleAdsAccessTokenStore extends SnapchatAccessTokenStore {
  constructor(inner: SecretStore, refresh: (refreshToken: string) => Promise<RefreshedTokens>, now: () => number = Date.now) {
    super(inner, refresh, now, isGoogleAdsRef);
  }
}
