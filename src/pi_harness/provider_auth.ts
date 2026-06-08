import { AuthStorage, type AuthStatus } from "@earendil-works/pi-coding-agent";

import { createProfileAuthStorage } from "./codex_shared_auth.js";
import {
  type AgentProfileId,
  type HarnessProvider,
  OPENAI_CODEX_PROVIDER,
  assertProfileId,
  opencodeAuthPath,
} from "./profile_config.js";

export function createHarnessAuthStorage(profileId: AgentProfileId, provider: HarnessProvider): AuthStorage {
  if (provider === OPENAI_CODEX_PROVIDER) {
    return createProfileAuthStorage(assertProfileId(profileId));
  }

  return AuthStorage.create(opencodeAuthPath());
}

export function providerHasAuth(profileId: AgentProfileId, provider: HarnessProvider): boolean {
  return createHarnessAuthStorage(profileId, provider).hasAuth(provider);
}

export function providerAuthStatus(profileId: AgentProfileId, provider: HarnessProvider): AuthStatus {
  return createHarnessAuthStorage(profileId, provider).getAuthStatus(provider);
}
