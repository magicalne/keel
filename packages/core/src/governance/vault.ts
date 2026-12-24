/**
 * Scoped per-profile SecretVault.
 * Secrets stay inside host/tool/source boundaries — never serialized into
 * LLM prompts, projections, or client apps.
 */

export class SecretVault {
  private readonly store = new Map<string, Map<string, string>>();

  set(profileId: string, key: string, value: string): void {
    let profileMap = this.store.get(profileId);
    if (!profileMap) {
      profileMap = new Map();
      this.store.set(profileId, profileMap);
    }
    profileMap.set(key, value);
  }

  get(profileId: string, key: string): string | undefined {
    return this.store.get(profileId)?.get(key) ?? this.store.get("*")?.get(key);
  }

  has(profileId: string, key: string): boolean {
    return this.get(profileId, key) !== undefined;
  }

  /** Never returns raw secret values — safe for diagnostics/UI. */
  listKeys(profileId: string): string[] {
    return [...(this.store.get(profileId)?.keys() ?? [])];
  }
}
