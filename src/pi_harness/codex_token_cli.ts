import { getSharedCodexAccessToken, sharedCodexAuthEnabled } from "./codex_shared_auth.js";
import { assertProfileId } from "./profile_config.js";

async function main(): Promise<void> {
  const profileId = assertProfileId(process.argv[2]);
  if (!sharedCodexAuthEnabled()) {
    throw new Error("Shared Codex auth is disabled");
  }

  const token = await getSharedCodexAccessToken(profileId);
  if (!token) {
    throw new Error(`No shared Codex access token available for ${profileId}`);
  }

  process.stdout.write(token);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
