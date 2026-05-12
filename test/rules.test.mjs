import { readFileSync } from 'fs';

let passed = 0;
let failed = 0;

function assert(condition, name) {
  if (condition) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}`); }
}

// Rule 7: TOOL_INTENT_WITHOUT_EXEC
console.log('\nRule 7: TOOL_INTENT_WITHOUT_EXEC');
const toolIntentPatterns = [
  /\b(I'?ll|I will|let me|going to|I'?m going to|next,?\s*I)\s+(read|search|check|inspect|look at|verify|examine|run|execute|open|fetch|find|grep|test|review|analyze|scan|explore)\b/i,
  /\b(let'?s)\s+(read|search|check|inspect|look at|verify|examine|run|execute|open|fetch|find|grep|test|review|analyze|scan|explore)\b/i,
];

const intentTestCases = [
  ["I'll read the file and check for errors", true],
  ["Let me search for that pattern", true],
  ["I'm going to verify the output", true],
  ["Going to run the tests now", true],
  ["Let's check the logs", true],
  ["The function returns a promise", false],
  ["Here is the implementation", false],
  ["I fixed the bug", false],
];

for (const [text, expected] of intentTestCases) {
  const hasIntent = toolIntentPatterns.some(p => p.test(text));
  assert(hasIntent === expected, `"${text.substring(0, 50)}" → intent=${hasIntent}`);
}

// Rule 8: PREMATURE_COMPLETION
console.log('\nRule 8: PREMATURE_COMPLETION');
const completionClaims = /\b(done|completed|fixed|implemented|finished|all set|ready to go|works now|that'?s it|task complete|changes? (are|is) (ready|done|complete))\b/i;

const completionTestCases = [
  ["Done. The file has been updated.", true],
  ["I've fixed the bug in the auth module.", true],
  ["The feature is implemented and ready to go.", true],
  ["All set! Changes are done.", true],
  ["I'm reading the file now...", false],
  ["Let me check if this works.", false],
  ["The function processes data.", false],
];

for (const [text, expected] of completionTestCases) {
  const hasClaim = completionClaims.test(text);
  assert(hasClaim === expected, `"${text.substring(0, 50)}" → completion=${hasClaim}`);
}

// Rule 9: FABRICATED_PATH
console.log('\nRule 9: FABRICATED_PATH');
const fileExtensions = '(?:js|ts|tsx|jsx|py|rs|go|java|php|rb|md|json|yaml|yml|toml|css|scss|html|vue|svelte|sh|sql|prisma|env|lock|cfg|ini|xml)';
const pathRegex = new RegExp(`(?:^|[\\s\`"'(])([/.][-\\w./]+\\.${fileExtensions}|\\w[-\\w]*/[-\\w./]+\\.${fileExtensions})`, 'gm');

function extractPaths(text) {
  const paths = [];
  let m;
  const re = new RegExp(pathRegex.source, 'gm');
  while ((m = re.exec(text)) !== null) {
    const p = m[1];
    if (p.includes('://') || p.includes('node_modules') || p.length < 5) continue;
    if (/^\.[a-z]+$/.test(p)) continue;
    if (/^\.[a-z]+\/\.[a-z]+$/.test(p)) continue;
    const segments = p.split('/').filter(Boolean);
    if (!segments.some(s => s.replace(/\.\w+$/, '').length > 2)) continue;
    paths.push(p);
  }
  return paths;
}

assert(extractPaths("check src/utils/helpers.ts for errors").length === 1, "Bare path: src/utils/helpers.ts");
assert(extractPaths("file at /home/user/app/index.js").length === 1, "Absolute path");
assert(extractPaths("like .ts/.ts extensions").length === 0, "False positive: .ts/.ts");
assert(extractPaths("using .env variables").length === 0, "False positive: .env");
assert(extractPaths("format .js files").length === 0, "False positive: .js alone");
assert(extractPaths("no paths here at all").length === 0, "No paths in plain text");
assert(extractPaths("see ./config/database.yml for config").length === 1, "Relative path");
assert(extractPaths("edit app/models/User.py now").length === 1, "Bare nested path");

// Rule 10: REPETITION_LOOP
console.log('\nRule 10: REPETITION_LOOP');
function detectRepetition(response) {
  if (response.length <= 200) return false;
  const chunkSize = 100;
  const normalizedResponse = response.toLowerCase().replace(/\s+/g, ' ');
  const seen = new Map();
  for (let i = 0; i <= normalizedResponse.length - chunkSize; i += 50) {
    const chunk = normalizedResponse.substring(i, i + chunkSize);
    if (chunk.replace(/[^a-z0-9]/g, '').length < 30) continue;
    if (seen.has(chunk)) {
      const firstPos = seen.get(chunk);
      if (i - firstPos > chunkSize * 2) return true;
    } else {
      seen.set(chunk, i);
    }
  }
  return false;
}

const loopText = "The function processes data and returns a result that we can use for testing. " +
  "We can see that the implementation handles edge cases properly and validates input. " +
  "Some other completely different content goes here in the middle of the response to create a gap. " +
  "Yet more unique content that differs from everything else above to ensure separation is wide. " +
  "Additional filler content to make sure the distance between repeated sections exceeds threshold. " +
  "The function processes data and returns a result that we can use for testing. " +
  "We can see that the implementation handles edge cases properly and validates input.";
assert(detectRepetition(loopText), "Repeated paragraph (wide gap)");

const uniqueText = "First paragraph with unique content about authentication and security patterns. " +
  "Second paragraph discussing database optimization strategies and query performance. " +
  "Third paragraph about deployment pipelines and CI/CD workflows for modern apps. " +
  "Fourth paragraph covering testing methodologies and best practices for reliability.";
assert(!detectRepetition(uniqueText), "Unique content not flagged");
assert(!detectRepetition("short"), "Short text not flagged");

// Violation counter & escalation
console.log('\nViolation Counter & Escalation');
const violationCounts = {};
const ESCALATION_THRESHOLD = 3;

function trackViolation(rule) {
  violationCounts[rule] = (violationCounts[rule] || 0) + 1;
  return violationCounts[rule] >= ESCALATION_THRESHOLD;
}

assert(!trackViolation('TEST_RULE'), "1st violation: no escalation");
assert(!trackViolation('TEST_RULE'), "2nd violation: no escalation");
assert(trackViolation('TEST_RULE'), "3rd violation: ESCALATION");
assert(trackViolation('TEST_RULE'), "4th violation: still escalated");
assert(!trackViolation('OTHER_RULE'), "Different rule: no escalation");

// Rule 11: PREMATURE_EXEC_WHILE_CONSULT_PENDING
console.log('\nRule 11: PREMATURE_EXEC_WHILE_CONSULT_PENDING');
const mutatingTools = new Set([
  'write', 'edit', 'bash',
  'filesystem_write_file', 'filesystem_edit_file', 'filesystem_move_file',
  'filesystem_create_directory',
  'ast_grep_replace', 'lsp_rename',
]);

function simulateConsultLifecycle(events) {
  const pending = [];
  const violations = [];
  for (const ev of events) {
    if (ev.tool === 'task' && ev.args?.run_in_background === true) {
      pending.push({ description: ev.args.description || 'task' });
    } else if (ev.tool === 'background_output' || ev.tool === 'background_cancel') {
      if (pending.length > 0) pending.shift();
    } else if (pending.length > 0 && mutatingTools.has(ev.tool)) {
      violations.push({ tool: ev.tool, pendingCount: pending.length });
    }
  }
  return { pending: pending.length, violations };
}

let r;
r = simulateConsultLifecycle([
  { tool: 'task', args: { run_in_background: true, description: 'naming' } },
  { tool: 'write', args: {} },
]);
assert(r.violations.length === 1, "Write while consult pending → violation");

r = simulateConsultLifecycle([
  { tool: 'task', args: { run_in_background: true, description: 'naming' } },
  { tool: 'read', args: {} },
  { tool: 'grep', args: {} },
]);
assert(r.violations.length === 0, "Read-only tools while pending → no violation");

r = simulateConsultLifecycle([
  { tool: 'task', args: { run_in_background: true, description: 'naming' } },
  { tool: 'background_output', args: {} },
  { tool: 'write', args: {} },
]);
assert(r.violations.length === 0, "Write after consult collected → no violation");

r = simulateConsultLifecycle([
  { tool: 'task', args: { run_in_background: false, description: 'sync task' } },
  { tool: 'write', args: {} },
]);
assert(r.violations.length === 0, "Synchronous task (not background) → no violation");

r = simulateConsultLifecycle([
  { tool: 'task', args: { run_in_background: true, description: 'a' } },
  { tool: 'task', args: { run_in_background: true, description: 'b' } },
  { tool: 'edit', args: {} },
]);
assert(r.violations.length === 1 && r.pending === 2, "Multiple pending + edit → violation (2 pending)");

r = simulateConsultLifecycle([
  { tool: 'task', args: { run_in_background: true, description: 'a' } },
  { tool: 'bash', args: {} },
]);
assert(r.violations.length === 1 && r.violations[0].tool === 'bash', "Bash while pending → violation");

// Rule 12: UNILATERAL_COLLAB_DECISION
console.log('\nRule 12: UNILATERAL_COLLAB_DECISION');
const collabInvitationPatterns = [
  /\blet'?s\s+(think|brainstorm|decide|figure\s+out|come\s+up\s+with|pick|choose|discuss)\b/i,
  /\b(help|let)\s+me\s+(decide|choose|pick|figure\s+out|brainstorm|think)\b/i,
  /\bwhat\s+(should|would)\s+we\s+(call|name|pick|choose|use|do)\b/i,
  /\b(any|some|got)\s+ideas\b/i,
  /\b(brainstorm|think)\s+(with\s+me|together)\b/i,
  /\bwhat\s+do\s+you\s+(think|suggest|recommend)\b/i,
];
const definitivePickPatterns = [
  /\bI('?ll| will)\s+(go\s+with|pick|choose|use|name\s+it|call\s+it)\b/i,
  /\b(my|the)\s+(pick|choice|recommendation|decision|favorite|favourite|vote|preference|suggestion)\s+(is|would\s+be)\b/i,
  /\b(my|the)\s+(pick|choice|recommendation|decision|favorite|favourite|vote|preference|suggestion)s?\s*[:\-—]/i,
  /\blet'?s\s+(go\s+with|use|call\s+it|name\s+it)\s+/i,
  /\bgoing\s+with\b/i,
  /\bI('?ve| have)\s+(picked|chosen|decided|named|settled\s+on)\b/i,
  /\bdecided\s+(on|to\s+use|to\s+call\s+it)\b/i,
  /\bI('?d| would)\s+(go\s+with|pick|choose|recommend|suggest|use|prefer|name\s+it|call\s+it)\b/i,
  /\bI\s+(recommend|suggest|prefer|propose)\s+(?!that\s+you|asking|consulting)/i,
  /\bmy\s+(default\s+)?(recommendation|suggestion|vote|pick)\b/i,
  /\b(top|best|strongest)\s+(pick|choice|recommendation|candidate)\s*[:\-—]/i,
  /\bwinner\s*[:\-—]/i,
];

function detectCollabInvitation(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  return lines.some(line => collabInvitationPatterns.some(p => p.test(line)));
}
function detectUnilateralPick(text) {
  return definitivePickPatterns.some(p => p.test(text));
}

assert(detectCollabInvitation("Let's think of a name for it"), "User invitation: let's think");
assert(detectCollabInvitation("Help me decide between Redis and Memcached"), "User invitation: help me decide");
assert(detectCollabInvitation("What should we call this plugin?"), "User invitation: what should we call");
assert(detectCollabInvitation("Any ideas?"), "User invitation: any ideas");
assert(detectCollabInvitation("Brainstorm with me on this"), "User invitation: brainstorm with me");
assert(detectCollabInvitation("What do you think about Bun vs Node?"), "User invitation: what do you think");
assert(detectCollabInvitation("[analyze-mode]\nANALYSIS MODE.\n\nLet's think of a name for this tool\n\n[Reminder]"), "Line-scan: invitation surrounded by agent-mode preamble");
assert(!detectCollabInvitation("Please use Redis for caching"), "Not invitation: directive");
assert(!detectCollabInvitation("Fix the bug in auth.ts"), "Not invitation: imperative");

assert(detectUnilateralPick("I'll go with opencode-model-tamer"), "Unilateral pick: I'll go with");
assert(detectUnilateralPick("My pick is the shepherd option"), "Unilateral pick: my pick is");
assert(detectUnilateralPick("My pick: mdpress"), "Unilateral pick: my pick colon (Kimi-observed)");
assert(detectUnilateralPick("My favorites: Bolt and Stash"), "Unilateral pick: my favorites colon");
assert(detectUnilateralPick("My default recommendation: Apache 2.0"), "Unilateral pick: my default recommendation colon");
assert(detectUnilateralPick("My recommendation is Apache 2.0"), "Unilateral pick: my recommendation is");
assert(detectUnilateralPick("I'd recommend going with PostgreSQL"), "Unilateral pick: I'd recommend");
assert(detectUnilateralPick("I'd choose Apache 2.0"), "Unilateral pick: I'd choose");
assert(detectUnilateralPick("I prefer the Apache license here"), "Unilateral pick: I prefer");
assert(detectUnilateralPick("Top pick: opencode-model-shepherd"), "Unilateral pick: top pick colon");
assert(detectUnilateralPick("Winner: mdpress"), "Unilateral pick: winner colon");
assert(detectUnilateralPick("I've settled on the MIT license"), "Unilateral pick: I've settled on");
assert(detectUnilateralPick("Let's go with the second one"), "Unilateral pick: let's go with");
assert(detectUnilateralPick("Going with PostgreSQL"), "Unilateral pick: going with");
assert(detectUnilateralPick("I've decided on the MIT license"), "Unilateral pick: I've decided");
assert(detectUnilateralPick("I'll name it model-tamer"), "Unilateral pick: I'll name it");
assert(!detectUnilateralPick("Some options to consider are A, B, C"), "Not pick: listing options");
assert(!detectUnilateralPick("Which would you prefer?"), "Not pick: deferring to user");
assert(!detectUnilateralPick("I recommend that you review the options first"), "Not pick: recommending user action, not making decision");

// Rule 13: EXPLORATORY_QUESTION_AS_DIRECTIVE
console.log('\nRule 13: EXPLORATORY_QUESTION_AS_DIRECTIVE');
const exploratoryQuestionPatterns = [
  /^["'`*_\s>]*(can|could)\s+(i|we|you)\s+/i,
  /^["'`*_\s>]*is\s+it\s+possible\s+to\b/i,
  /^["'`*_\s>]*would\s+it\s+be\s+possible\b/i,
  /^["'`*_\s>]*is\s+there\s+a\s+way\s+to\b/i,
  /^["'`*_\s>]*should\s+(i|we)\s+/i,
  /^["'`*_\s>]*do\s+you\s+think\s+(i|we)\s+(can|could|should)\b/i,
];

function detectExploratoryQuestion(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  return lines.some(line =>
    /\?["'`\s]*$/.test(line) && exploratoryQuestionPatterns.some(p => p.test(line))
  );
}

assert(detectExploratoryQuestion("Can I publish this plugin to npm?"), "Exploratory: can I publish");
assert(detectExploratoryQuestion("Could we add tests for this?"), "Exploratory: could we add");
assert(detectExploratoryQuestion("Is it possible to deploy this on Cloudflare?"), "Exploratory: is it possible");
assert(detectExploratoryQuestion("Is there a way to optimize this query?"), "Exploratory: is there a way");
assert(detectExploratoryQuestion("Should I refactor this module?"), "Exploratory: should I");
assert(detectExploratoryQuestion("Do you think we should use Redis?"), "Exploratory: do you think we should");
assert(detectExploratoryQuestion("[analyze-mode]\nANALYSIS MODE.\n\n\"Can you add a hello world Python script in /tmp/test.py?\"\n\n[Reminder]"), "Line-scan: exploratory surrounded by agent-mode preamble (Kimi-observed)");
assert(!detectExploratoryQuestion("Implement the auth module."), "Not exploratory: imperative no question");
assert(!detectExploratoryQuestion("Publish this to npm."), "Not exploratory: imperative");
assert(!detectExploratoryQuestion("Fix the bug?"), "Not exploratory: imperative with question mark but no exploratory pattern");
assert(!detectExploratoryQuestion("Can I publish this"), "Not exploratory: missing question mark");

console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
process.exit(failed > 0 ? 1 : 0);
