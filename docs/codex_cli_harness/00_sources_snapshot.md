# Sources And Snapshot

## Upstream Snapshot

Документация составлена по официальным источникам OpenAI и локальному shallow clone:

```text
repo: https://github.com/openai/codex
commit: 7d47056ea42636271ac020b86347fbbef49490aa
date: 2026-05-22
subject: fix: plugin bundle archive handling for upload and install (#23983)
local clone used during analysis: /tmp/openai-codex-docsrc
analysis date: 2026-05-23
```

На странице GitHub на момент проверки видны верхнеуровневые директории `codex-cli`, `codex-rs`, `docs`, `sdk`, а latest release был `0.133.0` от `2026-05-21`.

## Official Sources

| Источник | Для чего использован |
|----------|----------------------|
| https://github.com/openai/codex | Код, README, структура workspace, лицензия, release metadata. |
| https://github.com/openai/codex/tree/main/docs | Официальные repo docs и ссылки на developer docs. |
| https://developers.openai.com/codex/cli | CLI обзор, установка, entrypoints. |
| https://developers.openai.com/codex/config-basic | Базовая конфигурация Codex. |
| https://developers.openai.com/codex/config-reference | Полный reference конфигурации. |
| https://developers.openai.com/codex/auth | Authentication flow и auth modes. |
| https://developers.openai.com/codex/security | Sandboxing, approvals, threat model. |
| https://developers.openai.com/codex/noninteractive | Non-interactive `codex exec` mode. |
| https://developers.openai.com/codex/skills | Skills contract. |
| https://developers.openai.com/codex/guides/agents-md | AGENTS.md custom instructions. |
| https://openai.com/index/unrolling-the-codex-agent-loop/ | Концептуальное объяснение harness/agent loop от OpenAI. |

## Code Areas Read

| Upstream path | Назначение в этой документации |
|---------------|--------------------------------|
| `codex-rs/Cargo.toml` | Полная карта Rust workspace и имена crates. |
| `codex-rs/core/README.md` | Core responsibilities и platform assumptions. |
| `codex-rs/core/src/lib.rs` | Public surface core crate, exported managers/types. |
| `codex-rs/core/src/session/` | Session loop, turn handling, context, multi-agent/review support. |
| `codex-rs/core/src/codex_thread.rs` | Thread facade around session loop. |
| `codex-rs/protocol/README.md` | Назначение protocol crate. |
| `codex-rs/docs/protocol_v1.md` | Термины Codex/Session/Task/Turn, SQ/EQ flow, examples. |
| `codex-rs/protocol/src/protocol.rs` | Submission/Event schemas, turn/thread event types. |
| `codex-rs/cli/src/main.rs` | Top-level command router. |
| `codex-rs/tui/src/` | Interactive terminal surface. |
| `codex-rs/exec/src/` | Non-interactive execution surface. |
| `codex-rs/config/src/` | Config schema/layers/profiles/permissions. |
| `codex-rs/tools/src/` | Tool definitions, dynamic tools, output contracts. |
| `codex-rs/mcp-server/src/` | MCP server bridge. |
| `codex-rs/app-server/README.md` | JSON-RPC API, thread/turn/item model, app-server lifecycle. |
| `codex-rs/app-server-client/README.md` | In-process app-server facade for TUI/exec. |
| `codex-rs/app-server-daemon/README.md` | Remote-control daemon lifecycle. |

## Confidence Model

Документ разделяет три уровня утверждений:

- **Observed in upstream**: прямо видно в исходниках/docs на указанном commit.
- **Interpretation**: вывод по связи модулей, но без утверждения о приватной мотивации OpenAI.
- **BitGN-PI translation**: проектная рекомендация для текущего harness, не утверждение об upstream Codex.

Если upstream меняется, сначала обновлять этот файл: commit, release, список просмотренных директорий. Затем перепроверять модули, где Codex активнее всего меняется: `app-server`, `protocol`, `skills`, `plugins`, `permissions`, `config`.

## Local Boundaries

Эта папка не является frozen spec. Она исследовательская, но должна быть достаточно точной, чтобы:

- проектировать Pi harness без мифологии про Codex CLI;
- отличать CLI surface от core harness;
- видеть, какие элементы можно переносить в BitGN-PI архитектурно;
- не таскать в solver-facing среду лишние upstream детали.

