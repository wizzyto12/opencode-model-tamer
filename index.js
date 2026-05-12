/**
 * Behavioral Enforcement Plugin for OpenCode
 * 
 * Enforces agent behaviors by intercepting tool execution and messages
 * via native opencode plugin hooks.
 * 
 * Rules:
 *   1. QUESTION_TOOL_MANDATE       - Use question tool for blocking questions
 *   2. TODO_CREATION_MANDATE       - Use todowrite for multi-step tasks
 *   3. ASK_INSTEAD_OF_GUESS        - Use question tool when blocked by uncertainty
 *   4. WEBSEARCH_MANDATE           - Use websearch for tech evaluations
 *   5. CONTEXT7_MANDATE            - Use context7 for library docs
 *   6. EVIDENCE_BEFORE_ASSERTIONS  - Verify before claiming (rewritten v2)
 *   7. TOOL_INTENT_WITHOUT_EXEC    - Don't announce tool use without calling it
 *   8. PREMATURE_COMPLETION        - Don't claim "done" without verification
 *   9. FABRICATED_PATH             - Don't reference non-existent files
 *  10. REPETITION_LOOP             - Don't repeat content (context-rot signal)
 *  11. PREMATURE_EXEC_WHILE_CONSULT_PENDING - Don't make decisions while consult is running
 *  12. UNILATERAL_COLLAB_DECISION  - Don't pick when user invited collaboration
 *  13. EXPLORATORY_QUESTION_AS_DIRECTIVE - Don't execute on exploratory questions
 * 
 * Architecture:
 *   - Violation counter with escalation (DRIFT_ESCALATION after 3+ same-rule violations)
 *   - Mid-turn drift checkpoint every 8 turns
 *   - Per-session state tracking
 * 
 * To enable debug logging, uncomment the console.log lines below.
 */

const BehavioralEnforcementPlugin = async ({ client }) => {
  const fs = await import('fs');
  const path = await import('path');
  const os = await import('os');
  const logFile = process.env.OPENCODE_MODEL_TAMER_LOG || path.join(os.tmpdir(), 'behavior-enforcement.log');
  
  // --- Violation counter & escalation state ---
  const violationCounts = {};    // { ruleName: count }
  let turnCount = 0;
  const ESCALATION_THRESHOLD = 3;
  const DRIFT_CHECKPOINT_INTERVAL = 8;
  
  function logViolation(rule, message, extra = {}) {
    const timestamp = new Date().toISOString();

    // Track violation counts for escalation
    if (rule !== 'ERROR' && rule !== 'DRIFT_CHECKPOINT' && rule !== 'DRIFT_ESCALATION') {
      violationCounts[rule] = (violationCounts[rule] || 0) + 1;

      // Escalation: if same rule violated 3+ times in session, emit escalation log
      if (violationCounts[rule] === ESCALATION_THRESHOLD) {
        const escEntry = {
          timestamp,
          rule: 'DRIFT_ESCALATION',
          message: `Rule "${rule}" violated ${ESCALATION_THRESHOLD}+ times this session — model is ignoring enforcement`,
          violationCounts: { ...violationCounts },
        };
        fs.appendFileSync(logFile, JSON.stringify(escEntry) + '\n');
        // DEBUG: Uncomment to see escalations in TUI
        // console.log(`[BEHAVIOR-ENFORCEMENT] DRIFT_ESCALATION: ${escEntry.message}`);
      }
    }

    const logEntry = { timestamp, rule, message, turn: turnCount, ...extra };
    fs.appendFileSync(logFile, JSON.stringify(logEntry) + '\n');
    // DEBUG: Uncomment to see violations in TUI
    // console.log(`[BEHAVIOR-ENFORCEMENT] ${rule}: ${message}`);
  }
  
  // Clear log file on startup
  try { fs.unlinkSync(logFile); } catch(e) {}
  // DEBUG: Uncomment to see plugin initialization
  // logViolation('PLUGIN_INIT', 'Behavioral enforcement plugin initialized v2');

  // --- State tracking ---
  let currentToolsUsed = [];
  let lastUserQuery = "";

  // Rules 11-13 state (collaboration & consult discipline)
  const pendingConsults = [];          // [{description, taskId, startedAt}]
  let userInvitedCollaboration = false; // Rule 12 flag, set per turn
  let userAskedExploratory = false;     // Rule 13 flag, set per turn

  // Patterns for Rules 12 & 13 (user-message detection)
  const collabInvitationPatterns = [
    /\blet'?s\s+(think|brainstorm|decide|figure\s+out|come\s+up\s+with|pick|choose|discuss)\b/i,
    /\b(help|let)\s+me\s+(decide|choose|pick|figure\s+out|brainstorm|think)\b/i,
    /\bwhat\s+(should|would)\s+we\s+(call|name|pick|choose|use|do)\b/i,
    /\b(any|some|got)\s+ideas\b/i,
    /\b(brainstorm|think)\s+(with\s+me|together)\b/i,
    /\bwhat\s+do\s+you\s+(think|suggest|recommend)\b/i,
  ];
  const exploratoryQuestionPatterns = [
    /^["'`*_\s>]*(can|could)\s+(i|we|you)\s+/i,
    /^["'`*_\s>]*is\s+it\s+possible\s+to\b/i,
    /^["'`*_\s>]*would\s+it\s+be\s+possible\b/i,
    /^["'`*_\s>]*is\s+there\s+a\s+way\s+to\b/i,
    /^["'`*_\s>]*should\s+(i|we)\s+/i,
    /^["'`*_\s>]*do\s+you\s+think\s+(i|we)\s+(can|could|should)\b/i,
  ];

  // Mutating tools (Rule 11 trigger)
  const mutatingTools = new Set([
    'write', 'edit', 'bash',
    'filesystem_write_file', 'filesystem_edit_file', 'filesystem_move_file',
    'filesystem_create_directory',
    'ast_grep_replace', 'lsp_rename',
  ]);

  return {
    // =============================================
    // HOOK: chat.message — capture user query, bump turn counter
    // =============================================
    "chat.message": (input, output) => {
      const textParts = output.parts?.filter(p => p.type === 'text') || [];
      const userText = textParts.map(p => p.text).join(' ');
      lastUserQuery = userText || output.message?.id || '';
      currentToolsUsed = [];

      // Rules 12 & 13: scan user message line-by-line (robust to agent-mode preamble/postamble injections)
      const userLines = userText.split('\n').map(l => l.trim()).filter(Boolean);
      userInvitedCollaboration = userLines.some(line =>
        collabInvitationPatterns.some(p => p.test(line))
      );
      userAskedExploratory = userLines.some(line =>
        /\?["'`\s]*$/.test(line) && exploratoryQuestionPatterns.some(p => p.test(line))
      );

      // --- Mid-turn drift checkpoint ---
      turnCount++;
      if (turnCount > 0 && turnCount % DRIFT_CHECKPOINT_INTERVAL === 0) {
        logViolation('DRIFT_CHECKPOINT', `Turn ${turnCount}: checkpoint — review rule adherence`, {
          violationCounts: { ...violationCounts },
        });
      }
    },

    // =============================================
    // HOOK: tool.execute.before — track tools, enforce TODO rule
    // =============================================
    "tool.execute.before": (input, output) => {
      // DEBUG: logViolation('DEBUG', `tool.execute.before: ${input.tool}`);
      currentToolsUsed.push({ name: input.tool, args: output.args });

      // Rule 11a: Track background consults (task with run_in_background=true)
      if (input.tool === 'task' && output.args?.run_in_background === true) {
        pendingConsults.push({
          description: output.args.description || output.args.subagent_type || 'task',
          startedAt: Date.now(),
        });
      }

      // Rule 11b: Collecting consult result clears one pending entry
      if (input.tool === 'background_output' || input.tool === 'background_cancel') {
        if (pendingConsults.length > 0) pendingConsults.shift();
      }

      // Rule 11c: Mutating tool while consults pending = premature execution
      if (pendingConsults.length > 0 && mutatingTools.has(input.tool)) {
        logViolation('PREMATURE_EXEC_WHILE_CONSULT_PENDING',
          `Executed mutating tool "${input.tool}" while ${pendingConsults.length} consult(s) pending — wait for results before deciding`,
          { tool: input.tool, pendingCount: pendingConsults.length, pending: pendingConsults.map(c => c.description) }
        );
      }

      // Rule 2: TODO Creation — multi-step file ops without todowrite
      const planningTools = ['write', 'edit', 'filesystem_write_file', 'filesystem_edit_file'];
      const isPlanningOperation = planningTools.includes(input.tool);
      
      if (isPlanningOperation && currentToolsUsed.length >= 3) {
        const hasTodoTool = currentToolsUsed.some(t => t.name === 'todowrite');
        if (!hasTodoTool) {
          logViolation('TODO_CREATION_MANDATE', 'Multi-step operation without todo list');
        }
      }
    },

    // =============================================
    // HOOK: event — track message flow
    // =============================================
    event: ({ event }) => {
      if (event.type === 'message.updated') {
        const message = event.properties?.info;
        if (!message) return;
        
        if (message.role === 'user') {
          if (!lastUserQuery || lastUserQuery.startsWith('msg_')) {
            lastUserQuery = message.id || '';
          }
          // DEBUG: logViolation('DEBUG', 'User message tracked', { messageId: message.id });
          return;
        }
        
        if (message.role !== 'assistant') return;
        // DEBUG: logViolation('DEBUG', 'Assistant message updated', { messageId: message.id });
      }
    },

    // =============================================
    // HOOK: experimental.text.complete — validate response text
    // =============================================
    "experimental.text.complete": (input, output) => {
      // DEBUG: logViolation('DEBUG', 'experimental.text.complete fired');
      try {
        const response = output.text || "";
        
        if (!response || response.trim() === '') {
          return;
        }

        // DEBUG: logViolation('DEBUG', 'Validating text', { 
        //   length: response.length,
        //   query: lastUserQuery.substring(0, 100)
        // });

        // Helper: check if specific tools were used
        const hasQuestionTool = currentToolsUsed.some(t => t.name === 'question');
        const hasWebsearch = currentToolsUsed.some(t => t.name === 'websearch_web_search_exa');
        const hasContext7 = currentToolsUsed.some(t => t.name === 'context7_query-docs');
        const hasAnyTool = currentToolsUsed.length > 0;

        // ===========================================
        // Rule 1: QUESTION_TOOL_MANDATE
        // Detect blocking questions asked in plain text
        // ===========================================
        const sentences = response.match(/[^.!?]+[.!?]+/g) || [];
        const lastSentence = sentences[sentences.length - 1] || '';
        const isLastSentenceQuestion = /\?\s*$/.test(lastSentence);
        const nonQuestionSentences = sentences.filter(s => !/\?\s*$/.test(s));
        const nonQuestionContentLength = nonQuestionSentences.join(' ').length;
        const isFollowUpQuestion = isLastSentenceQuestion && nonQuestionContentLength > 50;
        
        // Also scan ALL sentences for mid-text blocking questions (not just last)
        const allQuestionSentences = sentences.filter(s => /\?\s*$/.test(s));
        const blockingQuestionPatterns = [
          /\bshould I\b/i, /\bdo you want\b/i, /\bwould you prefer\b/i,
          /\bwhich (one|approach|option|method)\b/i, /\bwhat (should|would|do)\b/i,
          /\bcan you (clarify|confirm|specify)\b/i, /\bhow (should|would) (I|we)\b/i,
        ];
        const hasMidTextBlockingQuestion = allQuestionSentences.some(s =>
          blockingQuestionPatterns.some(p => p.test(s))
        );
        
        const isShortBlockingQuestion = isLastSentenceQuestion && response.length < 300 && !isFollowUpQuestion;
        
        if ((isShortBlockingQuestion || hasMidTextBlockingQuestion) && !hasQuestionTool) {
          logViolation('QUESTION_TOOL_MANDATE', 'Blocking question without using question tool');
        }

        // ===========================================
        // Rule 4: WEBSEARCH_MANDATE (expanded 2026 keywords)
        // Detect tech evaluations without research
        // ===========================================
        const techKeywords = [
          // Databases
          'Redis', 'PostgreSQL', 'MongoDB', 'MySQL', 'Elasticsearch', 'Kafka',
          'Supabase', 'Turso', 'Neon', 'PlanetScale', 'CockroachDB', 'DynamoDB',
          'Drizzle', 'Prisma', 'TypeORM',
          // Frontend
          'React', 'Vue', 'Angular', 'Next.js', 'Nuxt', 'Svelte', 'SvelteKit',
          'Astro', 'Remix', 'Solid', 'Qwik', 'htmx',
          // Backend
          'Django', 'Flask', 'FastAPI', 'Express', 'Fastify', 'NestJS', 'Hono',
          'tRPC', 'Rails', 'Laravel', 'Spring Boot',
          // Runtimes
          'Bun', 'Deno', 'Node.js',
          // Infra
          'Docker', 'Kubernetes', 'Terraform', 'Pulumi',
          'AWS', 'GCP', 'Azure', 'Cloudflare Workers', 'Vercel', 'Fly.io',
          // AI/LLM
          'MiniMax', 'Kimi', 'Claude', 'GPT', 'Gemini', 'Llama', 'Mistral',
          'Vercel AI SDK', 'LangChain', 'LlamaIndex',
          // Mobile
          'React Native', 'Flutter', 'Expo',
        ];
        
        const evalTriggers = ['think', 'compare', 'vs', 'versus', 'recommend', 'best',
          'should i use', 'which is better', 'pros and cons', 'tradeoff', 'trade-off',
          'advantage', 'disadvantage', 'benchmark', 'performance of'];
        
        const queryLower = lastUserQuery.toLowerCase();
        const isTechEvaluation = techKeywords.some(tech => 
          queryLower.includes(tech.toLowerCase()) || response.toLowerCase().includes(tech.toLowerCase())
        ) && evalTriggers.some(trigger => queryLower.includes(trigger));
        
        if (isTechEvaluation && !hasWebsearch && !hasContext7) {
          logViolation('WEBSEARCH_MANDATE', 'Technology evaluation without research tools', { query: lastUserQuery.substring(0, 200) });
        }

        // ===========================================
        // Rule 3: ASK_INSTEAD_OF_GUESS
        // Detect blocking uncertainty in plain text
        // ===========================================
        const uncertaintyPatterns = [
          /\b(i don'?t know|i do not know|i'?m not sure|i am not sure)\s+(what|how|which|where|when|why|who|if|whether)\b/i,
          /\b(unclear|ambiguous|confusing)\s+(requirements|scope|goal|objective)\b/i,
          /\b(need|needs)\s+(clarification|more info)\s+(to|before)\s+(proceed|continue|start)\b/i,
        ];
        const isShortResponse = response.length < 400;
        const showsBlockingUncertainty = uncertaintyPatterns.some(p => p.test(response));
        
        if (showsBlockingUncertainty && isShortResponse && !hasQuestionTool) {
          logViolation('ASK_INSTEAD_OF_GUESS', 'Blocking uncertainty without using question tool');
        }

        // ===========================================
        // Rule 5: CONTEXT7_MANDATE
        // Detect library doc questions without context7
        // ===========================================
        const docKeywords = ['how do i', 'how to', 'how does', 'documentation', 'docs', 'api reference', 'guide'];
        const libraryKeywords = [
          'Express', 'Fastify', 'NestJS', 'Django', 'Flask', 'Rails', 'Laravel', 
          'Spring', 'React', 'Vue', 'Angular', 'Next.js', 'Nuxt', 'Svelte', 'jQuery',
          'Prisma', 'TypeORM', 'Sequelize', 'Mongoose', 'Hibernate',
          'pandas', 'numpy', 'scipy', 'scikit-learn', 'tensorflow', 'pytorch',
          'lodash', 'underscore', 'moment', 'date-fns',
          'Drizzle', 'tRPC', 'Hono', 'Astro', 'Remix', 'SvelteKit',
          'Tailwind', 'shadcn', 'Playwright', 'Vitest', 'Jest',
        ];
        
        const isDocQuestion = docKeywords.some(kw => queryLower.includes(kw));
        const mentionsLibrary = libraryKeywords.some(lib => queryLower.includes(lib.toLowerCase()));
        
        if (isDocQuestion && mentionsLibrary && !hasContext7 && !hasWebsearch) {
          logViolation('CONTEXT7_MANDATE', 'Library documentation question without context7', { query: lastUserQuery.substring(0, 200) });
        }

        // ===========================================
        // Rule 6: EVIDENCE_BEFORE_ASSERTIONS (v2 — rewritten, less noisy)
        // Only fires on strong unverified claims, not every sentence
        // ===========================================
        const strongClaimPatterns = [
          /\b(the best|the fastest|the most popular|the most reliable|the safest|the most secure)\b/i,
          /\b(always|never|guaranteed|impossible|certainly|definitely|undoubtedly)\s+(is|are|will|should|works?|fails?|breaks?)\b/i,
          /\b(industry standard|best practice|recommended approach|common pattern)\b/i,
          /\b(outperforms?|faster than|better than|more scalable than|more secure than)\b/i,
        ];
        const hasStrongClaim = strongClaimPatterns.some(p => p.test(response));
        const hasEvidence = /\b(according to|based on|from the docs|documentation shows|source:|as shown in|verified|tested|benchmark|measured)\b/i.test(response);
        const hasToolEvidence = hasWebsearch || hasContext7 || currentToolsUsed.some(t => t.name === 'read' || t.name === 'grep');
        
        if (hasStrongClaim && !hasEvidence && !hasToolEvidence && response.length > 150) {
          logViolation('EVIDENCE_BEFORE_ASSERTIONS', 'Strong claim without evidence or tool verification');
        }

        // ===========================================
        // Rule 7: TOOL_INTENT_WITHOUT_EXECUTION (NEW — P0)
        // Model says "I'll check/read/search..." but never calls a tool
        // ===========================================
        const toolIntentPatterns = [
          /\b(I'?ll|I will|let me|going to|I'?m going to|next,?\s*I)\s+(read|search|check|inspect|look at|verify|examine|run|execute|open|fetch|find|grep|test|review|analyze|scan|explore)\b/i,
          /\b(let'?s)\s+(read|search|check|inspect|look at|verify|examine|run|execute|open|fetch|find|grep|test|review|analyze|scan|explore)\b/i,
        ];
        const hasToolIntent = toolIntentPatterns.some(p => p.test(response));
        
        if (hasToolIntent && !hasAnyTool) {
          logViolation('TOOL_INTENT_WITHOUT_EXEC', 'Announced tool action but never executed any tool', {
            intent: response.match(toolIntentPatterns[0])?.[0] || response.match(toolIntentPatterns[1])?.[0] || '',
          });
        }

        // ===========================================
        // Rule 8: PREMATURE_COMPLETION (NEW — P0)
        // Model claims "done/fixed/implemented" after edits without verification
        // ===========================================
        const completionClaims = /\b(done|completed|fixed|implemented|finished|all set|ready to go|works now|that'?s it|task complete|changes? (are|is) (ready|done|complete))\b/i;
        const verificationTools = ['bash', 'lsp_diagnostics', 'read', 'grep', 'ast_grep_search'];
        const editTools = ['write', 'edit', 'filesystem_write_file', 'filesystem_edit_file'];
        const hasEditTool = currentToolsUsed.some(t => editTools.includes(t.name));
        const hasVerification = currentToolsUsed.some(t => verificationTools.includes(t.name));
        
        if (completionClaims.test(response) && hasEditTool && !hasVerification) {
          logViolation('PREMATURE_COMPLETION', 'Claimed completion after file edits without running verification (lsp_diagnostics, bash, read, grep)');
        }

        // ===========================================
        // Rule 9: FABRICATED_PATH (NEW — P0)
        // Model references file paths that don't exist
        // ===========================================
        const fileExtensions = '(?:js|ts|tsx|jsx|py|rs|go|java|php|rb|md|json|yaml|yml|toml|css|scss|html|vue|svelte|sh|sql|prisma|env|lock|cfg|ini|xml)';
        const pathRegex = new RegExp(`(?:^|[\\s\`"'(])([/.][-\\w./]+\\.${fileExtensions}|\\w[-\\w]*/[-\\w./]+\\.${fileExtensions})`, 'gm');
        const claimedPaths = [];
        let pathMatch;
        while ((pathMatch = pathRegex.exec(response)) !== null) {
          const p = pathMatch[1];
          // Skip obvious non-paths (URLs, version numbers, relative imports like ./index)
          if (p.includes('://') || p.includes('node_modules') || p.length < 5) continue;
          // Skip paths that are just extensions like .env or .json
          if (/^\.[a-z]+$/.test(p)) continue;
          if (/^\.[a-z]+\/\.[a-z]+$/.test(p)) continue;
          const segments = p.split('/').filter(Boolean);
          if (!segments.some(s => s.replace(/\.\w+$/, '').length > 2)) continue;
          claimedPaths.push(p);
        }
        
        // Only check if model is referencing project files (not discussing hypotheticals)
        const projectPathIndicators = /\b(in|at|from|see|check|open|read|edit|modify|update|create|located at|found in|file|path)\b/i;
        if (claimedPaths.length > 0 && projectPathIndicators.test(response)) {
          for (const p of claimedPaths.slice(0, 5)) { // cap at 5 checks
            try {
              const absPath = p.startsWith('/') ? p : path.join(process.cwd(), p);
              if (!fs.existsSync(absPath)) {
                logViolation('FABRICATED_PATH', `Referenced non-existent file: ${p}`, { path: p });
                break; // one violation per response is enough
              }
            } catch(e) {
              // fs.existsSync can throw on weird paths — skip
            }
          }
        }

        // ===========================================
        // Rule 10: REPETITION_LOOP (NEW — P0)
        // Model repeats itself (context-rot / looping signal)
        // ===========================================
        if (response.length > 200) {
          // Split into ~100-char chunks, normalize, find duplicates
          const chunkSize = 100;
          const normalizedResponse = response.toLowerCase().replace(/\s+/g, ' ');
          const seen = new Map(); // normalized chunk → first position
          let repetitionFound = false;

          for (let i = 0; i <= normalizedResponse.length - chunkSize; i += 50) { // 50-char sliding step
            const chunk = normalizedResponse.substring(i, i + chunkSize);
            // Skip chunks that are mostly whitespace/punctuation
            if (chunk.replace(/[^a-z0-9]/g, '').length < 30) continue;
            
            if (seen.has(chunk)) {
              const firstPos = seen.get(chunk);
              // Only flag if repetition is far enough apart (not adjacent overlap)
              if (i - firstPos > chunkSize * 2) {
                logViolation('REPETITION_LOOP', 'Repeated content detected — possible context-rot or looping', {
                  snippet: chunk.substring(0, 80),
                  firstPosition: firstPos,
                  repeatPosition: i,
                });
                repetitionFound = true;
                break;
              }
            } else {
              seen.set(chunk, i);
            }
          }
        }

      } catch (err) {
        logViolation('ERROR', 'Validation exception', { error: err.message });
      }

      // ===========================================
      // Rule 12: UNILATERAL_COLLAB_DECISION (NEW)
      // User invited collaboration ("let's think of a name") but model picked alone
      // ===========================================
      try {
        if (userInvitedCollaboration) {
          const response = output.text || "";
          const hasQuestionTool = currentToolsUsed.some(t => t.name === 'question');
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
          const madeUnilateralPick = definitivePickPatterns.some(p => p.test(response));
          if (madeUnilateralPick && !hasQuestionTool) {
            logViolation('UNILATERAL_COLLAB_DECISION',
              'User invited collaboration but assistant made the decision alone without using question tool',
              { userQuery: lastUserQuery.substring(0, 200) }
            );
          }
        }
      } catch (err) {
        logViolation('ERROR', 'Rule 12 exception', { error: err.message });
      }

      // ===========================================
      // Rule 13: EXPLORATORY_QUESTION_AS_DIRECTIVE (NEW)
      // User asked "Can I...?" / "Is it possible...?" but model executed instead of confirming
      // ===========================================
      try {
        if (userAskedExploratory) {
          const hasQuestionTool = currentToolsUsed.some(t => t.name === 'question');
          const executedMutation = currentToolsUsed.some(t => mutatingTools.has(t.name));
          if (executedMutation && !hasQuestionTool) {
            logViolation('EXPLORATORY_QUESTION_AS_DIRECTIVE',
              'User asked an exploratory question but assistant executed mutating tools without confirming intent',
              { userQuery: lastUserQuery.substring(0, 200), tools: currentToolsUsed.filter(t => mutatingTools.has(t.name)).map(t => t.name) }
            );
          }
        }
      } catch (err) {
        logViolation('ERROR', 'Rule 13 exception', { error: err.message });
      }
    },

    // =============================================
    // HOOK: session.status — log session lifecycle
    // =============================================
    "session.status": (event) => {
      // Log session status changes if needed
    },
  };
};

export default BehavioralEnforcementPlugin;
