# PAC vs ECOM Runtime Comparison

Дата: 2026-06-08  
Scope: только агент-facing runtime API и observable behavior. Все вопросы вокруг orchestration, prompts, sessions, skills и прочей обвязки здесь не рассматриваются.

## Короткий вывод

PAC runtime и ECOM runtime похожи по форме, но не по смыслу.

Оба дают агенту набор inspect/mutate/finish инструментов. Но PAC runtime - это файлово-ориентированный task workspace. ECOM runtime - это commerce-oriented resource runtime, где кроме обычных чтений и записей есть typed evidence, exact resource metadata и отдельный command-execution канал.

Главное различие не в названиях инструментов, а в модели состояния:

- PAC: workspace files and directories.
- ECOM: simulated commerce resources with typed metadata, command side effects и stricter evidence handling.

## 1. Общая форма

У обоих runtime есть одинаковый базовый контур:

- inspect: `tree`, `list`, `read`, `search`, `find`
- mutate: `write`, `delete`
- control: `outcome`, `mutation_plan`, `answer`

То есть у агента в обоих случаях есть:

1. осмотр структуры,
2. чтение источников,
3. точечные изменения,
4. формальное подтверждение outcome,
5. финальный ответ с refs.

На этом сходство заканчивается быстрее, чем кажется.

## 2. Сравнение по ключевым осям

| Ось | PAC runtime | ECOM runtime | Что это значит |
|---|---|---|---|
| Базовая модель состояния | task workspace с файлами и директориями | simulated commerce resources и record-like state | PAC ближе к файловой системе, ECOM ближе к business state store. |
| Discovery tool | `context` | `stat` | PAC дает canonical time/context, ECOM дает exact metadata and writability for a path. |
| Read output | plain content plus light details | `content_type`, `sha256`, `truncated`, image attachment when applicable | ECOM делает evidence typed and auditable. |
| `tree` / `list` | workspace tree and directory listing | runtime resource tree and resource collection listing | Оба умеют навигацию, но навигация идет по разным сущностям. |
| `search` | regex over workspace content | pattern search over runtime resources | В ECOM search results explicitly carry truncation state. |
| `find` | find files/dirs by name and type | find paths by name and kind | PAC uses `type`; ECOM uses `kind` and более жесткий kind vocabulary. |
| `write` | file write, including optional line-range replacement | exact resource write, with `if_match_sha256` for existing resources | PAC supports partial edits; ECOM требует precondition на existing resource. |
| `delete` | delete a workspace file or directory path | delete an exact runtime path | В ECOM delete более жестко привязан к exact path. |
| Extra action channel | none | `exec` | Это самый сильный разлом: ECOM умеет отдельный command channel. |
| `mkdir` / `move` | available | not available | PAC behaves more like a local editor; ECOM does not expose path-creation/rename as first-class tools. |
| Answer refs | workspace paths, planning refs rejected | exact runtime paths or runtime-returned evidence ids, planning refs rejected | ECOM evidence model богаче и строже одновременно. |
| Result details | mostly text-centric with light metadata | typed metadata, evidence refs, truncation flags | ECOM surfaces completeness and provenance more explicitly. |

## 3. Tool-by-tool differences

### `context` vs `stat`

PAC gives `context`: canonical current time/context.  
ECOM gives `stat`: exact metadata for a runtime path, including kind, content type, and whether it is writable.

Это не косметика. Это разные вопросы:

- PAC asks: "what is the current runtime context?"
- ECOM asks: "what is this exact resource and can I change it?"

### `read`

PAC `read` is a straightforward workspace-file read, optionally with line numbering or line ranges.

ECOM `read` is a typed resource read:

- content type matters;
- SHA256 matters;
- truncation matters;
- images can be attached when the resource is image-like.

Практически это означает, что в ECOM чтение уже само по себе является evidence channel, а не просто текстовым dump'ом.

### `search` and `find`

PAC search/find behave like workspace discovery tools.

ECOM search/find behave like resource discovery tools and carry stronger incompleteness signaling:

- `search` can be truncated;
- `find` can be truncated;
- truncated discovery should not be treated as complete evidence.

Also:

- PAC `find` talks in `files` / `dirs`;
- ECOM `find` talks in `file` / `dir` kind semantics.

### `write`

PAC supports file writes and even partial line-range replacement.

ECOM supports exact resource writes, and when the target already exists, the write should be guarded by matching `sha256`.

That changes the safety model:

- PAC: "edit this file/path";
- ECOM: "replace this exact resource only if my observed version still matches."

### `delete`

PAC delete can remove a workspace file or directory path.

ECOM delete removes an exact runtime path.

The runtime effect is simpler to describe in ECOM, but stricter in scope: no broad filesystem-style editing behavior is implied.

### `mkdir` / `move` vs `exec`

PAC exposes filesystem-shaped mutation tools:

- `mkdir`
- `move`

ECOM does not expose those tools. Instead, it exposes `exec`.

That is the most important runtime difference:

- PAC lets the agent reshape paths directly.
- ECOM lets the agent run a command in the runtime, and that command may itself be state-changing.

So ECOM is not "file editing plus a few extra files". It is a command-aware runtime.

### `outcome`, `mutation_plan`, `answer`

The three control tools exist in both runtimes, but they sit on different state models.

PAC:

- answer refs are workspace-grounded;
- mutation is workspace mutation;
- the main risk is wrong path/line edits or overbroad filesystem changes.

ECOM:

- answer refs are exact runtime paths or runtime-returned evidence ids;
- mutation is commerce-state mutation;
- the main risk is unauthorized commerce action, stale evidence, or hidden command side effects.

## 4. RPC namespace difference

The transport layer names are also different:

- PAC uses `pcm_*`
- ECOM uses `ecom_*`

That matters because it reflects different runtime contracts, not just different content behind the same surface.

## 5. Evidence discipline

ECOM is stricter about evidence structure than PAC.

### PAC

- evidence is mostly path-based;
- read/search/find are usually enough to anchor a file-level answer;
- writes can be driven by path and line-range intent.

### ECOM

- evidence is path-based plus runtime-returned identifiers;
- `sha256` is part of the mutation safety story;
- truncation is explicit and must be handled as incomplete;
- `exec` output can itself become evidence, but only after checking exit code, stdout/stderr, and whether the command changed state.

This makes ECOM less forgiving of "good enough" reasoning.

## 6. Failure surface

PAC runtime failures are mostly workspace-shaped:

- wrong file or path;
- accidental line-range overwrite;
- directory handling mistakes;
- missing source file;
- overbroad mutation.

ECOM runtime failures are more business-shaped:

- unauthorized discount / refund / replacement / credit / installment action;
- payment-control or fraud-boundary bypass;
- stale or partial evidence;
- exact entity mismatch;
- privacy-sensitive leakage;
- unexpected side effects from command execution.

So the shape of risk changes even though the high-level agent loop looks similar.

## 7. What should not be conflated

Same tool name does not mean same semantics.

### `read`

Not the same:

- PAC = file/content read.
- ECOM = typed resource read with provenance and completeness metadata.

### `write`

Not the same:

- PAC = file write or line-range replacement.
- ECOM = exact resource write with checksum precondition on existing resources.

### `find`

Not the same:

- PAC = workspace search by file/dir type.
- ECOM = runtime path search by name and kind.

### `answer`

Not the same:

- PAC = workspace-grounded final answer.
- ECOM = runtime-grounded final answer with stricter evidence bookkeeping.

## 8. Bottom line

If you want the shortest correct summary:

- PAC runtime is a workspace editor with answer gating.
- ECOM runtime is a commerce resource runtime with answer gating and typed evidence.

PAC is closer to filesystem operations.  
ECOM is closer to transaction-safe resource operations with an explicit command channel.

The shared spine is small:

- inspect,
- mutate,
- prove outcome,
- answer.

Everything else is different enough that treating them as the same runtime would hide the real contract differences.
