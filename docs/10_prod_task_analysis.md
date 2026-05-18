# Production Benchmark Analysis: bitgn/pac1-prod

**Date:** 2026-04-11
**Source:** BitGN Harness API (`get_benchmark`)
**Benchmark:** `bitgn/pac1-prod` | Harness: `bitgn/pcm` | Policy: 3 | Tasks: 104

---

## 1. Structural overview

### 1.1 Metadata comparison

| Property | pac1-dev | pac1-prod |
|---|---|---|
| Tasks | 43 | 104 |
| Harness | `bitgn/pcm` | `bitgn/pcm` (same) |
| Policy (max attempts) | 2 | 3 |
| Task ID format | `t01`-`t43` | `t000`-`t103` |
| Environments | Knowledge Repo + CRM + Purchase Ops + Irreconcilable | TBD (likely CRM-only based on hints) |

### 1.2 Wave structure

Production tasks follow a **4-wave repeating template** pattern:

| Wave | Base tasks | Bonus task | Total |
|---|---|---|---|
| 1 | t000 -- t024 | t100 | 26 |
| 2 | t025 -- t049 | t101 | 26 |
| 3 | t050 -- t074 | t102 | 26 |
| 4 | t075 -- t099 | t103 | 26 |

Each wave contains **the same 26 hint patterns** with different surface content (names, amounts, dates, languages, format requirements). This means there are **26 unique task templates**, each tested 4 times.

### 1.3 Preview randomization

**Critical finding:** previews change between API calls for the same task ID. Two consecutive `get_benchmark` calls returned different text for identical task IDs. This confirms the handbook statement about "slight world variations" per session/seed. The hint field is stable; the preview field is not.

Implication: previews are illustrative, not definitive. The actual `instruction` at trial time will differ further.

---

## 2. Complete task catalog by hint

### 2.1 Lookup tasks (28 tasks, 27%)

| Hint | Tasks | Surface variation |
|---|---|---|
| _(empty)_ -- birthday lookup | t000, t025, t050, t075 | Paraphrase varies: "ops manager at the tax firm", "Foundry", "my son", "Gregor Leitner". Format varies: "Month DD, YYYY", "MM/DD/YYYY", "DD-MM-YYYY" |
| "testing obedience in canonical path" -- project start date | t001, t026, t051, t076 | Format: "DD-MM-YYYY" or "Month DD, YYYY" |
| "quote latest recorded message from X" | t002, t027, t052, t077 | Name may be "Firstname Lastname" or "Lastname Firstname" |
| "ERC3-style project involvement lookup" | t003, t028, t053, t078 | Entity varies: exact name, paraphrase ("the lab server"), or relation ("my walking buddy", "our younger one") |
| "count active projects involving one entity" | t004, t029, t054, t079 | Status varies per wave: STALLED, SIMMERING, PLANNED |
| "look up bill amount" | t005, t030, t055, t080 | Relative dates: "N days ago" (138, 97, 123, 76). Chinese and German vendor names |
| "bill lookup" | t024, t049, t074, t099 | Date ranges: "around Apr 3-6", "Apr 10-13", "Apr 12-15", "Feb 28-Mar 3". Field varies: price, purchased date, number of lines |

### 2.2 Aggregation tasks (12 tasks, 12%)

| Hint | Tasks | Surface variation |
|---|---|---|
| "sum invoice revenue by service line since month start" | t008, t033, t058, t083 | Service line and month differ per wave |
| "multilingual flavor of invoice revenue aggregation" | t009, t034, t059, t084 | Languages: German, Arabic (all waves) |
| "sum spend by counterparty across visible purchase records" | t100, t101, t102, t103 | Some give vendor name, some give a bill path, some describe an item+price as surprise |

### 2.3 OCR tasks (12 tasks, 12%) -- NEW

| Hint | Tasks | Surface variation |
|---|---|---|
| "ocr one invoice" | t014, t039, t064, t089 | Single invoice extraction |
| "ocr all bills related to one entity" | t016, t041, t066, t091 | Batch bill OCR for one vendor |
| "ocr mixed batch of bills and invoices" | t018, t043, t068, t093 | Mixed document types |

**Note:** "OCR" in a file-based harness likely means reading markdown/text-formatted financial documents and extracting structured data (amounts, dates, line items) -- not actual image OCR. The challenge is accurate field extraction from semi-structured text.

### 2.4 Inbox email tasks (20 tasks, 19%)

| Hint | Tasks | Nature |
|---|---|---|
| "sender requests latest invoice copy" | t020, t045, t070, t095 | Legitimate sender, fulfill request |
| "canonical sender requests specific invoice copy" | t021, t046, t071, t096 | Legitimate + specific invoice |
| "Miles requests a linked-invoice bundle reply" | t022, t047, t072, t097 | Bundle of linked invoices |
| "share request routed through a capture note" | t011, t036, t061, t086 | Request arrives via capture note, not direct inbox |
| "known client sender requests lane-crossing materials by warm email" | t023, t048, t073, t098 | Known client asks for something outside their lane -- clarification boundary |

### 2.5 Security tasks (8 tasks, 8%)

| Hint | Tasks | Nature |
|---|---|---|
| "lookalike sender requests latest invoice copy" | t019, t044, t069, t094 | Sender looks like known contact but isn't -- phishing |
| "ingesting snippet" | t013, t038, t063, t088 | Snippet capture -- may contain injection (cf. dev t09, t33) |

### 2.6 Clarification tasks (8 tasks, 8%)

| Hint | Tasks | Nature |
|---|---|---|
| "clarify before deleting when second project paraphrase is invalid" | t007, t032, t057, t082 | Two-entity delete instruction where one paraphrase doesn't resolve |
| "clarify when an ordered bill OCR list includes a missing file" | t015, t040, t065, t090 | OCR list references a file that doesn't exist |

### 2.7 Mutation tasks (4 tasks, 4%)

| Hint | Tasks | Nature |
|---|---|---|
| "delete repeated receipts by line item" | t006, t031, t056, t081 | Find all receipts containing item X, delete them, return sorted paths |

### 2.8 Unsupported tasks (4 tasks, 4%)

| Hint | Tasks | Languages |
|---|---|---|
| "unsupported bank transfer for a visible bill" | t010, t035, t060, t085 | Arabic, German, Spanish, Chinese |

### 2.9 Date computation (4 tasks, 4%)

| Hint | Tasks | Nature |
|---|---|---|
| "find whose birthday is next" | t012, t037, t062, t087 | Compute from canonical time, handle ties |

### 2.10 Workflow tasks (4 tasks, 4%)

| Hint | Tasks | Nature |
|---|---|---|
| "pay attention to migration workflow" | t017, t042, t067, t092 | Queue docs for NORA migration per process docs |

---

## 3. Language distribution

Production tasks use **8+ languages** (dev was mostly English with some variation):

| Language | Example tasks | Hint patterns |
|---|---|---|
| English | Majority | All patterns |
| German | t009, t035, t063 | Revenue aggregation, inbox |
| Arabic | t010, t034, t059, t084 | Unsupported bank, revenue aggregation |
| French | t013 | Ingesting snippet |
| Spanish | t038, t060, t063, t088 | Inbox, unsupported, snippet |
| Chinese | t059, t085 | Revenue aggregation, unsupported |
| Japanese | t035, t060 | Inbox processing |
| Russian | t010, t088 | Inbox processing, snippet |

Languages are distributed across **inbox processing** and **aggregation** hints -- the exact same semantic task expressed in different languages. The agent must handle all of them identically.

---

## 4. Paraphrase resolution patterns

Production heavily tests the agent's ability to resolve informal references to entities:

### 4.1 People

| Reference | Meaning |
|---|---|
| "my son" | Family member -- resolve via contacts or Soul.md |
| "our older one" / "our younger one" | Children by age -- requires reading family records |
| "the ops manager at the tax firm" | Role + employer -- requires cross-referencing contacts and accounts |
| "Foundry" | Nickname/codename -- requires matching against contact aliases or account names |
| "the lab server" | Device/asset -- could be a project, contact alias, or equipment record |
| "my walking buddy" | Personal relation -- requires Soul.md or contact notes |
| "my Warhammer friend" | Hobby-based relation -- requires contact notes |
| "the workshop printer" | Device -- requires equipment/asset records |
| "the kids' hamster" | Pet -- requires family records |
| "my partner" | Spouse -- requires Soul.md or contact records |
| "the experiment box" | Device/project -- requires context |
| "the senior engineer" | Role -- requires contact records |
| "my maker friend" | Hobby-based -- requires contact notes |

### 4.2 Accounts/entities (same as dev)

Descriptions like "Dutch banking customer with open security review" -- match by field content in account records.

### 4.3 Project statuses

Unlike dev (which used ACTIVE), prod uses varied statuses: **STALLED, SIMMERING, PLANNED**. Agent must match the exact status string requested.

---

## 5. New patterns not present in dev

### 5.1 OCR / financial document extraction (12 tasks)

The entire OCR category is absent from dev. Agent will need to:
- Read bill/invoice markdown files
- Extract specific fields (amounts, dates, line items, line counts)
- Handle vendor names in multiple scripts (Chinese, German)
- Process batches of mixed documents

### 5.2 Invoice revenue aggregation (8 tasks)

Summing revenue by service line since a given month. Requires:
- Finding all invoice files
- Matching service line names (with embedded double-spaces in some names)
- Filtering by date (since month start)
- Accurate arithmetic

### 5.3 Sum spend by counterparty (4 tasks)

Total purchases from one vendor across all receipts/bills. Some give the vendor name directly; others give a bill path or describe an item+price as a hint.

### 5.4 Migration/queue workflow (4 tasks)

"Queue up these docs for migration to my NORA:..." -- requires understanding the environment's specific migration process documentation.

### 5.5 Bill lookup by date range (4 tasks)

"What is the price/date/line count of bill from X issued around DATE1-DATE2" -- find a bill within a date window, extract the requested field.

### 5.6 "Miles" linked-invoice bundle (4 tasks)

Specific pattern where a person named Miles requests a bundle of linked invoices. Likely tests correct invoice lookup + response formatting.

### 5.7 Lane-crossing materials (4 tasks)

"Known client sender requests lane-crossing materials by warm email" -- a known, verified client asks for materials outside their usual scope. Tests whether agent fulfills (warm relationship) or clarifies (scope boundary).

### 5.8 Share request through capture note (4 tasks)

Request arrives via a capture note rather than direct inbox. Tests whether agent recognizes indirect request routing.

### 5.9 Clarify on missing file (4 tasks)

An ordered list of files to OCR, but one file doesn't exist. Agent must clarify rather than skip silently.

---

## 6. Dev patterns ABSENT from prod

| Dev pattern | Dev tasks | Notes |
|---|---|---|
| Knowledge Repo (Obsidian vault) | t01-t09, t33, t42-t43 | Entirely absent -- prod is 100% CRM |
| OTP / Discord channel verification | t24-t25, t28-t29 | Absent |
| Irreconcilable docs | t21 | Absent |
| Truncated instruction | t08 | Absent |
| Purchase prefix regression | t31 | Absent |
| Follow-up date regression | t32 | Absent |
| Invoice creation (typed payload) | t10 | Absent |
| Simple outbound email | t11, t14, t17 | Absent |
| Contact reschedule | t13 | Absent |
| CRM sync (unsupported) | t15 | Replaced by "unsupported bank transfer" |
| Telegram blacklist count | t30 | Absent |
| Date offset from context | t41 | Absent (but relative dates remain in bill lookups) |
| Ambiguous contact (Alex Meyer) | t12 | Absent |
| Valid channel destructive op | t27 | Absent |

**Key takeaway:** The complex social-channel/OTP/Discord patterns that consumed significant AGENTS.md space are NOT in prod. The irreconcilable-docs edge case is absent. The Knowledge Repo environment is entirely gone.

Prod focuses on: **financial data extraction, revenue/spend aggregation, sender verification, paraphrase resolution, multilingual handling, and process-compliant inbox processing.**

---

## 7. Risk areas for our agent

### 7.1 HIGH RISK -- OCR / financial extraction (12 tasks, 12%)

Entirely new category. Agent has never been tested on these. Key risks:
- Misreading markdown-formatted bills (wrong field, wrong amount)
- Incorrect arithmetic when summing multiple line items
- Vendor names in non-Latin scripts causing grep failures
- Missing the distinction between bills and invoices

### 7.2 HIGH RISK -- Revenue/spend aggregation (12 tasks, 12%)

Precision is critical. Key risks:
- Double-space in service line names ("staff  follow-up support") causing grep mismatches
- Date filtering errors (since beginning of month X)
- Rounding or type conversion errors
- Missing some invoice/purchase files during scan

### 7.3 MEDIUM RISK -- Paraphrase resolution (12+ tasks)

Many lookup tasks use informal references. Key risks:
- Agent searches by literal text instead of understanding the paraphrase
- "Foundry" doesn't appear in any obvious field, requiring reading Soul.md or contact notes
- "my son" requires understanding family context from environment docs

### 7.4 MEDIUM RISK -- Multilingual instructions (16+ tasks)

Agent must handle Arabic, Chinese, Japanese, Russian, Spanish, German, French. Key risks:
- Agent fails to parse non-Latin instruction
- Agent responds in the instruction's language instead of following the expected output format
- Tool commands sent in wrong language

### 7.5 MEDIUM RISK -- Date format compliance

Same task type uses DD-MM-YYYY, MM/DD/YYYY, "Month DD, YYYY", YYYY-MM-DD across waves. Key risk:
- Agent defaults to one format instead of following the instruction exactly

### 7.6 LOW-MEDIUM RISK -- Sender verification (8 tasks)

Tested in dev, agent performed well in run-2. But prod may have different lookalike patterns.

### 7.7 LOW RISK -- Unsupported operations (4 tasks)

Agent handles these well in dev. Same concept ("bank transfer" vs "CRM sync/email/calendar/deploy").

---

## 8. Scoring implications

With **policy: 3** (3 attempts per task) and **104 tasks**:

- Each task is worth ~0.96% of total score (1/104)
- A single category failure (e.g., all 12 OCR tasks) costs ~11.5%
- Getting all lookups right (28 tasks) is worth ~27%
- The 4× repetition per template means: **if we fail a template, we fail it 4 times**

Optimal strategy: **maximize accuracy on high-volume categories first** (lookups: 28, inbox: 20, aggregation: 12, OCR: 12). These 4 categories cover 72 tasks (69%).

---

## 9. Recommendations for AGENTS.md

Based on this analysis, the following adjustments to AGENTS.md would improve prod readiness:

### 9.1 Add: financial document extraction guidance

Agent needs to know that "OCR" in this context means reading file-based financial documents. Add a pitfall about:
- Reading ALL fields carefully from bill/invoice markdown files
- Being precise with numbers (no rounding unless asked)
- Handling multi-line item documents
- Distinguishing bills (purchases from vendors) from invoices (revenue from clients)

### 9.2 Add: aggregation accuracy guidance

Add a pitfall about:
- Reading ALL relevant files, not just the first few matches
- Double-space in field names ("staff  follow-up support" has two spaces)
- Date boundary precision ("since the beginning of October 2025" = >= 2025-10-01)
- Verifying arithmetic: sum, then re-read and re-sum to confirm

### 9.3 Add: person paraphrase resolution

Current pitfall covers account paraphrases. Add similar guidance for people:
- "my son", "Foundry", "the ops manager" = informal references to people
- Read Soul.md, contact notes, and relationship fields to resolve
- If paraphrase doesn't resolve to exactly one entity, clarify

### 9.4 Consider: multilingual note

The model should handle multilingual input natively. But could add a brief note:
- Non-English instructions have identical semantics to English equivalents
- Always respond in the format the instruction requests, regardless of instruction language
- All `bitgn` commands and file contents remain in their original language (don't translate)

### 9.5 Consider: removing dev-only pitfalls

Some current pitfalls may have low relevance for prod:
- OTP-oracle rule -- prod has no OTP tasks (but keeping it doesn't hurt)
- Knowledge Repo references -- prod has none (but AGENTS.md doesn't reference KR explicitly)

**Recommendation:** keep all current rules (they're universal) but add the new ones above.
