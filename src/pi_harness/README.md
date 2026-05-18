# Pi Harness

Project-local Pi setup and OAuth profile management live here.

Profiles are stored under `.pi/profiles/pi-1` through `.pi/profiles/pi-5`.
Each profile has its own `PI_CODING_AGENT_DIR`, `settings.json`, `sessions/`, and ignored `auth.json`.

Useful commands:

```bash
npm run profiles:setup
npm run profiles:status
npm run profiles:doctor
npm run profiles:auth-phase -- pi-1
npm run profiles:login -- pi-1
npm run profiles:login-all
npm run pi:profile -- pi-1 -- --version
```

`profiles:auth-phase` starts the OpenAI Codex OAuth flow far enough to create and print the login URL, then exits without storing credentials. Actual authorization is done with `profiles:login` or `profiles:login-all`.
