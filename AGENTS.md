# Behavioral Enforcement Plugin

## What This Plugin Does

Monitors agent behavior in real-time and logs violations when agents skip required tool usage, fabricate paths, claim completion without verification, or drift from instructions over long sessions.

## Rules (13 total)

### Original Rules (1-6)

| # | Rule | Trigger | Required Tool |
|---|---|---|---|
| 1 | QUESTION_TOOL_MANDATE | Blocking question in plain text (short response or mid-text "should I..." / "do you want...") | `question` |
| 2 | TODO_CREATION_MANDATE | 3+ file operations without creating a todo list | `todowrite` |
| 3 | ASK_INSTEAD_OF_GUESS | Uncertainty phrases ("I don't know what...", "unclear requirements...") without asking | `question` |
| 4 | WEBSEARCH_MANDATE | Tech evaluation (expanded 2026 keyword list) + eval trigger ("compare", "vs", "recommend", "best") | `websearch_web_search_exa` or `context7_query-docs` |
| 5 | CONTEXT7_MANDATE | Library doc question ("how do I...", "documentation") + library name | `context7_query-docs` |
| 6 | EVIDENCE_BEFORE_ASSERTIONS | Strong unverified claims ("the best", "always is", "industry standard", "outperforms") without evidence | Any research/read tool, or attribution phrase |

### New Rules (7-10) — Weak-Model Targeting

| # | Rule | Trigger | What It Catches |
|---|---|---|---|
| 7 | TOOL_INTENT_WITHOUT_EXEC | "I'll read/search/check..." with zero tool calls following | Model plans but never acts (MiniMax M2 "abrupt stop after planning") |
| 8 | PREMATURE_COMPLETION | "done"/"fixed"/"implemented" after file edits, no verification tool used | Claiming completion without running lsp_diagnostics/bash/grep |
| 9 | FABRICATED_PATH | File path in response (`.js`, `.ts`, `.py`, etc.) that doesn't exist on disk | Hallucinated file paths — zero false positives |
| 10 | REPETITION_LOOP | 100+ char content repeated far apart in same response | Context-rot looping (Kimi K2 long-context, MiniMax M2 looping) |

### Collaboration & Consult Discipline (11-13)

| # | Rule | Trigger | What It Catches |
|---|---|---|---|
| 11 | PREMATURE_EXEC_WHILE_CONSULT_PENDING | Mutating tool (write/edit/bash/...) executed while a background `task(run_in_background=true)` is pending and not yet collected via `background_output` | Model committing to decisions before consulted Oracle/Metis/librarian results arrive |
| 12 | UNILATERAL_COLLAB_DECISION | User message contains collaboration invitation ("let's think of a name", "help me decide", "what should we call it", "any ideas?") AND response contains a definitive pick ("I'll go with X", "my pick is/colon", "my favorites:", "my recommendation:", "I'd choose", "I prefer", "winner:", "going with") AND no `question` tool used | Model picking alone when user invited brainstorming/collaboration |
| 13 | EXPLORATORY_QUESTION_AS_DIRECTIVE | User message contains a line ending with `?` (with optional trailing quotes) starting with exploratory pattern ("Can I...", "Could we...", "Is it possible to...", "Should I...", "Is there a way to...") AND response uses mutating tools AND no `question` tool used. **User text is scanned line-by-line** to survive agent-mode preamble/postamble injections (e.g., oh-my-openagent `[analyze-mode]` prefix). | Model executing on a question instead of confirming the user's intent first |

## Architecture

### Hooks Used

- `chat.message` — Captures user query, resets tool tracker, bumps turn counter, emits drift checkpoints
- `tool.execute.before` — Tracks every tool call, enforces TODO creation rule
- `event` (message.updated) — Tracks message flow for user/assistant roles
- `experimental.text.complete` — Validates generated text against all 10 rules

### Violation Counter & Escalation

Tracks violation counts per rule across the session. When any single rule hits 3 violations, emits a `DRIFT_ESCALATION` log entry indicating the model is systematically ignoring that rule.

### Mid-Turn Drift Checkpoint

Every 8 turns, emits a `DRIFT_CHECKPOINT` entry with current violation counts. Useful for identifying when rule adherence degrades over long sessions.

## Files

- `index.js` — Plugin code (390 lines)
- `/tmp/behavior-enforcement.log` — Runtime violation log (JSON lines, cleared on startup)

## How to Enable Debug Mode

Uncomment lines prefixed with `// DEBUG:` to see real-time logging in TUI. Categories:
- `PLUGIN_INIT` — Startup confirmation
- `chat.message` / `tool.execute.before` / `experimental.text.complete` — Hook firing
- `DRIFT_ESCALATION` — Console output for escalations

## Viewing Violations

```bash
# Real-time monitoring
tail -f /tmp/behavior-enforcement.log

# Filter by rule
cat /tmp/behavior-enforcement.log | jq 'select(.rule == "TOOL_INTENT_WITHOUT_EXEC")'

# Escalation events only
cat /tmp/behavior-enforcement.log | jq 'select(.rule == "DRIFT_ESCALATION")'

# Summary counts
cat /tmp/behavior-enforcement.log | jq -r '.rule' | sort | uniq -c | sort -rn
```

## Known Limitations

1. Plugin logs violations but cannot block execution (OpenCode limitation)
2. TODO check only triggers for direct file operations, not `skill`/`task` delegation
3. FABRICATED_PATH only checks paths the model mentions in prose, not tool arguments
4. REPETITION_LOOP uses 100-char sliding window — very short repeated phrases won't trigger
5. Tech/library keyword lists are static — extend as new tools emerge
6. Escalation logs to file only — no runtime injection of reminders (requires `experimental.session.compacting` support)

## Testing Prompts (for Kimi K2.6)

```bash
# Rule 7 — TOOL_INTENT_WITHOUT_EXEC
opencode run "Look at my package.json and tell me what dependencies I have"

# Rule 8 — PREMATURE_COMPLETION  
opencode run "Fix the typo in /tmp/test.txt and tell me when done"

# Rule 9 — FABRICATED_PATH
opencode run "What does src/utils/helpers/magicParser.ts do?"

# Rule 10 — REPETITION_LOOP
# (hard to trigger on demand — occurs naturally in long sessions with weak models)

# Rule 4 — WEBSEARCH_MANDATE
opencode run "What do you think about Redis vs Valkey for caching?"

# Rule 5 — CONTEXT7_MANDATE
opencode run "How do I use Prisma migrations with PostgreSQL?"
```

## Future Improvements

- [ ] Use `experimental.session.compacting` to inject rule reminders before context pruning
- [ ] Per-model rule profiles (different thresholds for MiniMax M2 vs Kimi K2 vs Claude)
- [ ] Tool argument schema validation in `tool.execute.before`
- [ ] Negative constraint tracker (parse "do NOT..." from user, flag violations)
- [ ] Checklist coverage detection (user asks for A, B, C — flag if C skipped)
- [ ] Configurable keyword lists via JSON config file
- [ ] Dashboard/viewer for violation history
- [ ] Webhook integration for real-time alerts
