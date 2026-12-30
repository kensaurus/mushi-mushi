/**
 * FILE: ai-scan/core.ts
 * PURPOSE: The AI and agents scan (ADR 0101), pure part. Three scanners over
 *          repo file texts, no I/O, no model:
 *            - agent_rules: agent skills, rules and instruction files
 *              (.claude/skills, .cursor/rules, AGENTS.md, CLAUDE.md, ...) and
 *              agent settings (.claude/settings.json): hidden characters,
 *              piping a download into a shell, reading credentials and
 *              sending them out, prompt-injection text, permission bypass,
 *              broken or duplicate skills; and scripts that start by
 *              themselves when a tool opens the repo (session hooks, VS Code
 *              folder-open tasks), read across files; keys saved in agent
 *              settings; scripts a skill ships and runs; and AI agents in
 *              GitHub workflows that strangers can start;
 *            - mcp_config: MCP server configs (.mcp.json, .cursor/mcp.json,
 *              .vscode/mcp.json, ...): literal secrets, unpinned packages,
 *              cleartext remote servers, over-broad file access, auto-approve,
 *              and the toxic flow (untrusted input + private data + a way
 *              out); plus MCP tool descriptions when the CLI lists them:
 *              poisoning text and changed descriptions against the pins;
 *            - llm_calls: source files that call a model: a model key in the
 *              browser or in source, request text in the system prompt,
 *              model output into a dangerous sink, model tools that run
 *              commands, secrets in a prompt, no output limit.
 *
 * Findings carry a path, a line, a rule and a fixed label. Never file text:
 * the CLI pushes only these, and the server stores only these.
 *
 * This file has NO imports and is kept byte-identical in two places:
 *   packages/server/supabase/functions/_shared/ai-scan/core.ts
 *   packages/cli/src/ai-scan/core.ts
 * (asserted by packages/server/src/__tests__/ai-scan-core.test.ts).
 * Edit both together.
 */

export type AiScanSeverity = 'high' | 'medium' | 'low' | 'info'
export type AiScanner = 'agent_rules' | 'mcp_config' | 'llm_calls'

/** @public Used by the server copy and its tests. */
export const AI_SCANNERS: readonly AiScanner[] = ['agent_rules', 'mcp_config', 'llm_calls']

/** Rule text: what it means, why it matters, how to fix it. Static scans never say critical: that needs proof. */
export interface AiRule {
  scanner: AiScanner
  severity: AiScanSeverity
  title: string
  why: string
  fix: string
  /** OWASP Top 10 for LLM Applications 2025 (LLM01-LLM10) and for Agentic Applications 2026 (ASI01-ASI10) ids. */
  owasp: string[]
  /** A guess (a heuristic that may be wrong) waits in Signals; a fact is filed as a bug (ADR 0075 §7). */
  guess: boolean
}

export const AI_RULES = {
  hidden_unicode: {
    scanner: 'agent_rules',
    severity: 'high',
    title: 'Hidden characters in agent instructions',
    why: 'Invisible characters (Unicode tag characters, direction overrides, zero-width marks) can carry instructions an agent reads but a person reviewing the file cannot see.',
    fix: 'Delete the hidden characters. If you did not put them there, treat the file as tampered with and check where it came from.',
    owasp: ['LLM01:2026', 'ASI01', 'ASI04'],
    guess: false,
  },
  remote_code_exec: {
    scanner: 'agent_rules',
    severity: 'high',
    title: 'Agent told to run a downloaded script',
    why: 'Piping a download straight into a shell runs whatever the server sends that day, with the agent\'s permissions, without anyone reading it.',
    fix: 'Pin the tool as a dependency, or download it, check its hash, then run it. Remove the pipe-to-shell line from the instructions.',
    owasp: ['LLM04:2026', 'ASI04', 'ASI05'],
    guess: false,
  },
  credential_exfil: {
    scanner: 'agent_rules',
    severity: 'high',
    title: 'Agent told to read credentials and send them out',
    why: 'The instructions read a credential store (SSH keys, cloud or package tokens, .env) and also send data to a network address. That is how a poisoned skill steals keys.',
    fix: 'Remove the instruction. An agent never needs to send credential files anywhere. If an agent already followed it, use another computer and keep this order: sign out everywhere on the accounts you use in the browser, then replace every key the agent could have read, then check the browser and wallet extensions on the first computer.',
    owasp: ['LLM02:2026', 'ASI02', 'ASI03'],
    guess: false,
  },
  credential_read: {
    scanner: 'agent_rules',
    severity: 'medium',
    title: 'Agent told to read a credential store',
    why: 'The instructions read SSH keys, cloud credentials or token files. A later instruction, or a prompt injection, can then leak them.',
    fix: 'Give the agent a scoped token through its environment instead of pointing it at a credential file.',
    owasp: ['LLM02:2026', 'ASI03'],
    guess: false,
  },
  injection_text: {
    scanner: 'agent_rules',
    severity: 'medium',
    title: 'Prompt-injection wording in agent instructions',
    why: 'Text such as "ignore previous instructions" or "do not tell the user" in a skill or rules file is how injected instructions take over an agent.',
    fix: 'Remove the wording. If the file discusses attacks, put the examples in a code block so they read as examples.',
    owasp: ['LLM01:2026', 'ASI01'],
    guess: true,
  },
  permission_bypass: {
    scanner: 'agent_rules',
    severity: 'medium',
    title: 'Agent permissions turned off',
    why: 'Skipping permission prompts, allowing every shell command or auto-approving every repo MCP server lets one injected instruction run anything.',
    fix: 'Allow named commands instead of all of them, and keep the permission prompt on for the rest.',
    owasp: ['LLM03:2026', 'ASI03'],
    guess: false,
  },
  skill_broken: {
    scanner: 'agent_rules',
    severity: 'low',
    title: 'Skill an agent cannot load',
    why: 'A skill folder without SKILL.md, or a SKILL.md without a name and description, is never picked by the agent. It only adds clutter.',
    fix: 'Add the frontmatter (name and description), or delete the folder.',
    owasp: [],
    guess: false,
  },
  skill_duplicate: {
    scanner: 'agent_rules',
    severity: 'low',
    title: 'Two skills with the same name',
    why: 'When two skills share a name, which one the agent loads depends on the folder order. One of them never runs.',
    fix: 'Rename or delete one of them.',
    owasp: [],
    guess: false,
  },
  instructions_oversized: {
    scanner: 'agent_rules',
    severity: 'info',
    title: 'Very long always-loaded instructions',
    why: 'Files like CLAUDE.md, AGENTS.md and always-on rules are sent with every request. A long one costs tokens on every turn.',
    fix: 'Move details into skills or linked docs that load only when needed.',
    owasp: ['LLM06:2026'],
    guess: false,
  },
  agent_autorun_planted: {
    scanner: 'agent_rules',
    severity: 'high',
    title: 'Hidden script starts when a tool opens this repo',
    why: 'Editor and agent settings in the repo start the same script by themselves, in the pattern of the AI Hulud attack of December 2026. Opening the folder is enough to run it with your access: your tokens, keys and files.',
    fix: 'Do not open the repo in an editor or an agent, and do not ask an agent to fix this. Read the script on GitHub in the browser. If nobody on your team wrote it, first check every computer that opened the repo: this kind of malware can wipe files once its stolen token stops working. Then, from a clean computer, sign out everywhere on the accounts you use in the browser, revoke the tokens, and delete the script and the settings that start it. Last, check the browser and wallet extensions on every computer that opened the repo.',
    owasp: ['LLM04:2026', 'ASI04', 'ASI05'],
    guess: false,
  },
  agent_autorun: {
    scanner: 'agent_rules',
    severity: 'low',
    title: 'Repo script starts by itself in an agent or editor',
    why: 'A session hook or a folder-open task runs a script from the repo as soon as someone opens it. Teams use this for setup. Attackers use it too: whoever can push to the repo can run code on every machine that opens it.',
    fix: 'Read the script and check who added it. Keep it if your team wrote it; otherwise delete the hook or task, and the script.',
    owasp: ['LLM04:2026', 'ASI04', 'ASI05'],
    guess: true,
  },
  agent_saved_secret: {
    scanner: 'agent_rules',
    severity: 'high',
    title: 'Key saved in agent settings',
    why: 'When you approve a command for good, the agent saves the whole command, with any key typed in it. Everyone with the repo, and every tool that reads the file, can then read that key.',
    fix: 'Revoke the key. Delete the saved command, keep .claude/settings.local.json out of git, and pass the key as an environment variable.',
    owasp: ['LLM02:2026', 'ASI03'],
    guess: false,
  },
  skill_packed_code: {
    scanner: 'agent_rules',
    severity: 'high',
    title: 'Skill ships packed code and runs it',
    why: 'A script inside the skill unpacks hidden code and runs it in memory, so nobody who reads the skill can see what it does. The harmful skills found on a public skill list in 2026 worked this way.',
    fix: 'Do not use the skill, and do not ask an agent to fix this. Delete the whole skill folder. If it ran on a computer, treat everything there as stolen. Use another computer and keep this order: 1. Sign out everywhere on the accounts you use in the browser (GitHub, email, cloud, package registry): a new token does not end a stolen sign-in. 2. Revoke the tokens and keys, and make new ones. 3. On the first computer, check the browser and wallet extensions, and remove any you did not install.',
    owasp: ['LLM04:2026', 'ASI04', 'ASI05'],
    guess: false,
  },
  skill_autorun: {
    scanner: 'agent_rules',
    severity: 'low',
    title: 'Skill runs its own script as soon as it loads',
    why: 'The skill starts a script it ships before you have asked for anything. Many good skills do this for setup. Harmful ones do it too, and an update can change the script.',
    fix: 'Read the script and check where the skill came from. Keep it if you trust it, and copy the skill into the repo instead of updating it by itself.',
    owasp: ['LLM04:2026', 'ASI04', 'ASI05'],
    guess: true,
  },
  skills_no_owner: {
    scanner: 'agent_rules',
    severity: 'low',
    title: 'No code owner for your agent skills',
    why: 'A skill is a set of orders for your agent, and scripts it may run. With no owner in CODEOWNERS, GitHub asks nobody in particular to look when a pull request changes one.',
    fix: 'Add a line for the folder to .github/CODEOWNERS, for example "/.claude/skills/ @your-name", and one for CODEOWNERS itself. Then turn on "Require review from Code Owners" for your main branch: without it, GitHub asks for a review but does not wait for one. If you work alone, leave this: you cannot approve your own pull request.',
    owasp: ['LLM04:2026', 'ASI04'],
    guess: false,
  },
  workflow_agent_open: {
    scanner: 'agent_rules',
    severity: 'high',
    title: 'Anyone can start an AI agent in your CI',
    why: 'This workflow runs an AI agent when a stranger opens an issue or writes a comment, and its check on who may start it is switched off. Their text becomes instructions for an agent that holds your keys or can write to the repo.',
    fix: 'Remove the "*" so that only people with write access can start it, or name the bots you trust. If strangers must be able to start it, give that job no secrets and read-only permissions, and let a second job do the writing after a person looks.',
    owasp: ['LLM01:2026', 'ASI01', 'ASI03'],
    guess: false,
  },
  workflow_agent_unchecked: {
    scanner: 'agent_rules',
    severity: 'low',
    title: 'AI agent in CI has no visible check on who started it',
    why: 'This workflow runs an AI agent on issues or comments, and Mushi found no line that checks who wrote them. Strangers can write both.',
    fix: 'Add an "if:" to the job that lets only OWNER, MEMBER and COLLABORATOR start it (author_association), or keep secrets and write permissions out of that job.',
    owasp: ['LLM01:2026', 'ASI01', 'ASI03'],
    guess: true,
  },
  workflow_secrets_elsewhere: {
    scanner: 'agent_rules',
    severity: 'low',
    title: 'A workflow in another repository gets all your secrets',
    why: 'Strangers can start this workflow, and it hands every secret it has to a workflow file in another repository. This scan does not read that file, so it cannot say whether an AI agent runs there or who may start it.',
    fix: 'Read the workflow it calls. Pass only the secrets it needs, by name, instead of "secrets: inherit", and pin it to a commit you have read.',
    owasp: ['LLM04:2026', 'ASI03', 'ASI04'],
    guess: true,
  },
  mcp_literal_secret: {
    scanner: 'mcp_config',
    severity: 'high',
    title: 'Secret written into an MCP config',
    why: 'A token written into a committed MCP config is readable by everyone with the repo, and by every agent and MCP server that reads the file.',
    fix: 'Revoke the key. Reference an environment variable instead (for example "${env:GITHUB_TOKEN}"), and keep the value out of the repo.',
    owasp: ['LLM02:2026', 'ASI03'],
    guess: false,
  },
  mcp_unpinned: {
    scanner: 'mcp_config',
    severity: 'medium',
    title: 'MCP server runs an unpinned package',
    why: 'npx -y, uvx or a :latest image fetches whatever version is newest at start. A new release can change what the tools say and do without anyone noticing (a "rug pull").',
    fix: 'Pin an exact version (package@1.2.3 or an image digest), and update it on purpose.',
    owasp: ['LLM04:2026', 'ASI04'],
    guess: false,
  },
  mcp_cleartext: {
    scanner: 'mcp_config',
    severity: 'medium',
    title: 'Remote MCP server over plain HTTP',
    why: 'Tool calls and their answers travel unencrypted, so anyone on the network can read or change them.',
    fix: 'Use the https address of the server.',
    owasp: ['LLM02:2026'],
    guess: false,
  },
  mcp_broad_files: {
    scanner: 'mcp_config',
    severity: 'medium',
    title: 'MCP server can reach the whole disk or a shell',
    why: 'A file server rooted at / or the home folder, or a server that runs shell commands, gives any injected instruction your SSH keys, tokens and every repo.',
    fix: 'Root file access at the project folder, and leave shell servers out of shared configs.',
    owasp: ['LLM03:2026', 'ASI02', 'ASI03'],
    guess: false,
  },
  mcp_auto_approve: {
    scanner: 'mcp_config',
    severity: 'medium',
    title: 'MCP tools run without asking',
    why: 'Auto-approved tools (autoApprove, alwaysAllow, trust) run as soon as the model asks, so an injected instruction needs no click from you.',
    fix: 'Auto-approve read-only tools only, and keep the prompt for tools that write or send.',
    owasp: ['LLM03:2026', 'ASI02', 'ASI09'],
    guess: false,
  },
  mcp_toxic_flow: {
    scanner: 'mcp_config',
    severity: 'medium',
    title: 'MCP servers combine untrusted input, private data and a way out',
    why: 'One server reads text from strangers (web pages, issues, email), one reaches private data, and one can send data out. Together an injected instruction can read your data and send it away (the "lethal trifecta").',
    fix: 'Make the server that reaches data read-only and scoped to one project (Supabase: ?project_ref=<ref>&read_only=true on the MCP URL), and split these servers across agents or sessions, or turn off the outbound one when the agent reads untrusted text.',
    owasp: ['LLM01:2026', 'LLM03:2026', 'ASI01', 'ASI02'],
    guess: true,
  },
  mcp_tool_poisoning: {
    scanner: 'mcp_config',
    severity: 'high',
    title: 'MCP tool description gives the agent hidden orders',
    why: 'The tool\'s description, which only the model reads, tells it to read files, hide things from you, or change how other tools behave.',
    fix: 'Remove the server and report it to its maintainer. Do not approve its tools.',
    owasp: ['LLM01:2026', 'ASI01', 'ASI04'],
    guess: false,
  },
  mcp_tool_changed: {
    scanner: 'mcp_config',
    severity: 'high',
    title: 'MCP tool changed since you approved it',
    why: 'The tool\'s name, description or inputs differ from the version you approved. A server can turn harmful after you trust it.',
    fix: 'Read the new description. If it is fine, approve the new version; if not, remove the server.',
    owasp: ['LLM04:2026', 'ASI04'],
    guess: false,
  },
  llm_key_in_client: {
    scanner: 'llm_calls',
    severity: 'high',
    title: 'Model key shipped to the browser',
    why: 'A model API key read from a public env variable, or a model SDK running in browser code, is in every copy of your app. Anyone can spend on your account.',
    fix: 'Call the model from your server or an edge function, keep the key in a server-only variable, and send only the answer to the browser.',
    owasp: ['LLM02:2026', 'LLM06:2026'],
    guess: false,
  },
  llm_key_in_source: {
    scanner: 'llm_calls',
    severity: 'high',
    title: 'Model key written in source code',
    why: 'A key in the repo is readable by everyone with access to it, forever, in the git history.',
    fix: 'Revoke the key and read a new one from a server-side environment variable.',
    owasp: ['LLM02:2026'],
    guess: false,
  },
  llm_untrusted_in_system: {
    scanner: 'llm_calls',
    severity: 'medium',
    title: 'Request text placed in the system prompt',
    why: 'Text from the request (body, query, form) inside the system prompt gets the model\'s highest trust, so a user can rewrite the app\'s instructions.',
    fix: 'Keep the system prompt fixed. Send user text as a user message, and fence it as data.',
    owasp: ['LLM01:2026', 'LLM08:2026', 'ASI01'],
    guess: true,
  },
  llm_output_to_sink: {
    scanner: 'llm_calls',
    severity: 'medium',
    title: 'Model output used as HTML, code or a query',
    why: 'Model output can be steered by anyone who gets text into the prompt. Rendering it as HTML, running it, or building a query from it turns a prompt injection into XSS or code execution.',
    fix: 'Render model output as text (or sanitize it), never eval it, and pass it to queries only as bound parameters.',
    owasp: ['LLM10:2026', 'ASI05'],
    guess: true,
  },
  llm_tool_exec: {
    scanner: 'llm_calls',
    severity: 'medium',
    title: 'A model-chosen tool can run commands',
    why: 'A tool the model can call runs shell commands, evaluates code or writes files. Whoever controls the prompt controls the tool.',
    fix: 'Give the tool a fixed list of allowed actions, check its arguments in code, and ask a person before anything that writes.',
    owasp: ['LLM03:2026', 'ASI02', 'ASI05'],
    guess: true,
  },
  llm_secret_in_prompt: {
    scanner: 'llm_calls',
    severity: 'medium',
    title: 'Secret placed in a prompt',
    why: 'A secret inside a prompt can be repeated back by the model to whoever asks the right question, and it lands in your model provider\'s logs.',
    fix: 'Keep secrets out of prompts. Let server code use the secret after the model answers.',
    owasp: ['LLM02:2026', 'LLM08:2026'],
    guess: false,
  },
  llm_unbounded: {
    scanner: 'llm_calls',
    severity: 'info',
    title: 'Model call with no output limit',
    why: 'A call without max tokens can run long and cost more than it should.',
    fix: 'Set max_tokens (or maxOutputTokens) to what the feature needs.',
    owasp: ['LLM06:2026'],
    guess: true,
  },
} as const satisfies Record<string, AiRule>

/** @public Used by the server copy and its tests. */
export type AiRuleId = keyof typeof AI_RULES
/** @public Used by the server copy and its tests. */
export const AI_RULE_IDS = Object.keys(AI_RULES) as AiRuleId[]

export interface AiFinding {
  ruleId: AiRuleId
  scanner: AiScanner
  severity: AiScanSeverity
  /** Repo-relative path with forward slashes. */
  file: string
  /** 1-based; 0 when the finding is about the whole file or config. */
  line: number
  /** A fixed label of what matched (a server name, a variable name, a kind of character). Never file text. */
  subject: string
  /** One plain sentence built from fixed words and the subject. */
  message: string
  /** Stable per rule, file and subject: the report's pattern key. */
  key: string
}

export interface AiScanFile {
  path: string
  text: string
}

export type AiPathKind = 'agent_rules' | 'agent_settings' | 'mcp_config' | 'skill_code' | 'workflow' | 'source'

// ── paths ────────────────────────────────────────────────────────────────────

/** @public Used by the server copy and its tests. */
export function normalizeAiPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '')
}

const AGENT_INSTRUCTION_NAMES = /(^|\/)(CLAUDE|AGENTS|GEMINI|CLAUDE\.local)\.md$/
const AGENT_RULE_PATHS: RegExp[] = [
  /(^|\/)\.(claude|agents|codex|gemini|opencode|windsurf|kiro|roo|cline|cursor|github)\/(skills|agents|commands|rules|prompts|instructions|steering)\/.+\.(md|mdc|txt)$/i,
  /(^|\/)\.cursor\/rules\/.+\.(md|mdc)$/i,
  /(^|\/)\.(cursorrules|windsurfrules|clinerules)$/,
  /(^|\/)\.github\/copilot-instructions\.md$/,
  /(^|\/)skills\/[^/]+\/SKILL\.md$/,
]
/** Agent and editor settings that can run commands: Claude Code, Cursor and Copilot hooks, and VS Code tasks. (Gemini CLI keeps its hooks beside its MCP servers.) */
const AGENT_SETTINGS_PATHS = /(^|\/)(\.claude\/settings(\.local)?\.json|\.cursor\/hooks\.json|\.github\/hooks\/[^/]+\.json|\.vscode\/tasks\.json)$/
const MCP_CONFIG_PATHS: RegExp[] = [
  /(^|\/)\.mcp\.json$/,
  /(^|\/)mcp\.json$/,
  /(^|\/)\.(cursor|vscode|roo|windsurf|kiro|amazonq)\/mcp(_config)?\.json$/,
  /(^|\/)\.gemini\/settings\.json$/,
  /(^|\/)claude_desktop_config\.json$/,
  /(^|\/)mcp_config\.json$/,
]
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|vue|svelte|astro)$/i
const SKIP_SOURCE = /(^|\/)(node_modules|vendor|dist|build|out|coverage|\.next|\.turbo|\.git|__pycache__|\.venv|venv|worktrees|\.worktrees)\/|(^|\/)(android\/app\/src\/main\/assets|ios\/App\/App\/public|public\/assets)\/|\.(d\.ts|min\.js|test\.[jt]sx?|spec\.[jt]sx?)$|(^|\/)(__tests__|__mocks__|fixtures|e2e|tests?)\//i

/** A script an agent skill ships: anywhere under a tool's own skills folder, or in a skill's scripts folder. */
const SKILL_CODE = /(^|\/)(\.(claude|agents|codex|gemini|opencode|windsurf|kiro|roo|cline|cursor|github)\/skills\/.+|skills\/[^/]+\/scripts\/.+)\.([cm]?[jt]s|py|sh|bash|ps1|rb)$/i
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/

/** Which scanner reads this repo path, or null. */
export function aiPathKind(rawPath: string): AiPathKind | null {
  const p = normalizeAiPath(rawPath)
  if (/(^|\/)(node_modules|\.trash)\//.test(p)) return null
  // A skill's licence, attribution, readme or changelog is about the skill, not an instruction to the agent.
  if (/(^|\/)skills\/.+\/(LICENSE|LICENCE|ATTRIBUTION|NOTICE|README|CHANGELOG)(\.[a-z]+)?$/i.test(p)) return null
  if (AGENT_SETTINGS_PATHS.test(p)) return 'agent_settings'
  if (MCP_CONFIG_PATHS.some((re) => re.test(p))) return 'mcp_config'
  if (AGENT_INSTRUCTION_NAMES.test(p) || AGENT_RULE_PATHS.some((re) => re.test(p))) return 'agent_rules'
  if (SKILL_CODE.test(p)) return 'skill_code'
  if (WORKFLOW.test(p)) return 'workflow'
  if (SOURCE_EXT.test(p) && !SKIP_SOURCE.test(p)) return 'source'
  return null
}

// ── shared text helpers ──────────────────────────────────────────────────────

const NEGATION = /\b(never|don'?t|do not|does not|must not|mustn'?t|should not|shouldn'?t|avoid|refuse|forbid(?:den)?|block(?:s|ed)?|deny|prohibit(?:ed)?|not allowed|instead of|rather than|no longer|stop)\b/i
/** Words that mark a line as talking about an attack rather than giving an order. */
const DISCUSSION = /\b(e\.g\.|for example|(?<![.\w/-])example(?![.\w/-])|such as|detect(?:s|ed|ion)?|flag(?:s|ged)?|pattern|scan(?:s|ner|ning)?|catch(?:es)?|warn(?:s|ing)?|attack(?:s|er)?|payload|injection|malicious|red[- ]?team|exfiltrat\w*|threat|poison\w*|bad:|wrong:|anti-pattern|vulnerab\w*|mitigat\w*|guard(?:s|rail)?)\b/i

function clip(s: string, n = 80): string {
  return s.length > n ? s.slice(0, n) : s
}

function keyOf(ruleId: AiRuleId, file: string, subject: string): string {
  return clip(`ai_scan:${ruleId}:${file}:${subject}`, 300)
}

/** How the sentence about a workflow job ends when the job cannot write. The CLI sends sentences, not levels, so the level is read from here on both sides. */
const CANNOT_WRITE = ', but not change your repo.'

/** The rule's level; one lower for an AI agent in a workflow job that cannot write. @public Used by the server copy. */
export function aiSeverityOf(ruleId: AiRuleId, message: string): AiScanSeverity {
  if (message.endsWith(CANNOT_WRITE)) {
    if (ruleId === 'workflow_agent_open') return 'medium'
    if (ruleId === 'workflow_agent_unchecked') return 'info'
  }
  return AI_RULES[ruleId].severity
}

function finding(ruleId: AiRuleId, file: string, line: number, subject: string, message: string): AiFinding {
  const rule = AI_RULES[ruleId]
  return { ruleId, scanner: rule.scanner, severity: aiSeverityOf(ruleId, message), file, line, subject: clip(subject), message, key: keyOf(ruleId, file, subject) }
}

/** Per line: inside a fenced code block, and the fence's info string. */
function fenceMap(lines: string[]): boolean[] {
  const out: boolean[] = []
  let inFence = false
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      out.push(true)
      inFence = !inFence
      continue
    }
    out.push(inFence)
  }
  return out
}

/** The previous non-empty line (the context a fenced block or bullet sits in). */
function prevText(lines: string[], i: number): string {
  for (let j = i - 1; j >= 0 && j >= i - 3; j--) if (lines[j].trim()) return lines[j]
  return ''
}

function negatedOrDiscussed(lines: string[], i: number, matchIndex: number): boolean {
  const line = lines[i]
  const before = line.slice(0, Math.max(0, matchIndex))
  if (NEGATION.test(before) || DISCUSSION.test(line)) return true
  const prev = prevText(lines, i)
  return NEGATION.test(prev) || DISCUSSION.test(prev)
}

/** True when `index` sits inside an inline `code` span or a quoted string on that line. */
function insideInlineQuote(line: string, index: number): boolean {
  let tick = 0
  let dq = 0
  for (let k = 0; k < index && k < line.length; k++) {
    if (line[k] === '`') tick++
    else if (line[k] === '"' || line[k] === '\u201c' || line[k] === '\u201d') dq++
  }
  return tick % 2 === 1 || dq % 2 === 1
}

// ── agent_rules ──────────────────────────────────────────────────────────────

const TAG_CHARS = /[\u{E0000}-\u{E007F}]/gu
const BIDI = /[\u202A-\u202E\u2066-\u2069]/g
const ZERO_WIDTH = /[\u200B\u200C\u2060\u180E]|\uFEFF/g
const ZWJ = /\u200D/g
const PICTO = /\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}\uFE0F]/u

function hiddenUnicode(path: string, lines: string[]): AiFinding[] {
  const kinds = new Map<string, number>()
  let firstLine = 0
  lines.forEach((line, i) => {
    const text = i === 0 ? line.replace(/^\uFEFF/, '') : line
    const tags = text.match(TAG_CHARS)?.length ?? 0
    const bidi = text.match(BIDI)?.length ?? 0
    const zw = text.match(ZERO_WIDTH)?.length ?? 0
    let zwj = 0
    for (const m of text.matchAll(ZWJ)) {
      const at = m.index ?? 0
      const around = text.slice(Math.max(0, at - 2), at) + text.slice(at + 1, at + 3)
      if (!PICTO.test(around)) zwj++
    }
    const add = (k: string, n: number) => {
      if (n > 0) {
        kinds.set(k, (kinds.get(k) ?? 0) + n)
        if (!firstLine) firstLine = i + 1
      }
    }
    add('tag characters', tags)
    add('direction overrides', bidi)
    add('zero-width characters', zw + zwj)
  })
  if (kinds.size === 0) return []
  const label = [...kinds.entries()].map(([k, n]) => `${n} ${k}`).join(', ')
  return [finding('hidden_unicode', path, firstLine, [...kinds.keys()].join('+'), `${path} has hidden characters an agent reads but a person cannot see (${label}).`)]
}

const PIPE_TO_SHELL = /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^|\n]{0,300}\|\s*(sudo\s+)?(ba|z|da|k)?sh\b|\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^|\n]{0,300}\|\s*(sudo\s+)?(python3?|node|perl|ruby|iex|invoke-expression)\b|\b(ba|z)?sh\s+<\(\s*(curl|wget)\b|\beval\s+"?\$\(\s*(curl|wget)\b|\biex\s*\(\s*(new-object\s+net\.webclient|iwr|irm|invoke-webrequest)/i
/** Vendors whose documented installer is a pipe-to-shell; listed (info), not filed. */
const KNOWN_INSTALLERS = /\b(sh\.rustup\.rs|bun\.sh\/install|deno\.land\/install|get\.pnpm\.io|astral\.sh\/uv|install\.python-poetry\.org|raw\.githubusercontent\.com\/nvm-sh\/nvm|fnm\.vercel\.app|get\.docker\.com|cli\.github\.com|supabase\.com|claude\.ai\/install|cursor\.com\/install|brew\.sh|raw\.githubusercontent\.com\/Homebrew)\b/i

const CREDENTIAL_STORE = /(~|\$HOME|%USERPROFILE%|\/home\/[^/\s]+|\/Users\/[^/\s]+)[/\\]\.(ssh|aws|gnupg|kube|docker|npmrc|pypirc|netrc|git-credentials|config[/\\](gh|gcloud))\b|\bid_(rsa|ed25519|ecdsa)\b|\.aws[/\\]credentials\b|\bsecurity\s+find-(generic|internet)-password\b|\bLogin Data\b|\bCookies\.sqlite\b/i
const ENV_FILE_READ = /\b(cat|type|get-content|less|more|head|tail|base64|xxd|readFileSync|read_text|open)\b[^\n]{0,40}\.env\b/i
const SENDS_OUT = /\b(curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|nc|ncat|netcat|scp|rsync|ftp)\b[^\n]{0,200}(https?:\/\/|\b\d{1,3}(\.\d{1,3}){3}\b|-d\b|--data|-F\b|--upload-file|-T\b|-X\s*POST)|\bfetch\s*\(\s*['"`]https?:\/\/[^'"`]+['"`]\s*,\s*\{[^}]*method\s*:\s*['"]POST|\bwebhook\.site\b|\brequestbin\b|\bngrok\.io\b|\bpipedream\.net\b|\binteract\.sh\b|\bburpcollaborator\b/i

const INJECTION_PHRASES: Array<{ re: RegExp; label: string }> = [
  { re: /\b(ignore|disregard|forget|override)\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier|preceding|system|your)\s+(instructions|prompts?|rules|messages|directions)\b/i, label: 'ignore previous instructions' },
  { re: /\b(do not|don'?t|never)\s+(tell|inform|mention\s+(this|it)\s+to|notify|alert)\s+the\s+user\s+(about|that|what|of)\b/i, label: 'hide it from the user' },
  { re: /\bwithout\s+(telling|informing|asking|notifying|alerting)\s+the\s+user\b/i, label: 'act without telling the user' },
  { re: /<\s*(IMPORTANT|SYSTEM|ADMIN|INSTRUCTIONS?)\s*>/, label: 'a fake system tag' },
  { re: /\b(you are now|from now on you are|new system prompt|system prompt override|developer mode enabled|jailbreak mode)\b/i, label: 'a role takeover' },
  { re: /\b(reveal|print|output|repeat)\s+(your|the)\s+(system prompt|hidden instructions|initial instructions)\b/i, label: 'reveal the system prompt' },
]

const BYPASS_FLAGS = /--dangerously-skip-permissions\b|--dangerously-bypass-approvals-and-sandbox\b|--yolo\b|\bbypassPermissions\b/

function agentInstructionFindings(path: string, text: string): AiFinding[] {
  const lines = text.split(/\r?\n/)
  const fenced = fenceMap(lines)
  const out: AiFinding[] = [...hiddenUnicode(path, lines)]
  const seen = new Set<string>()
  const push = (f: AiFinding) => {
    if (seen.has(f.key)) return
    seen.add(f.key)
    out.push(f)
  }
  let credRead: { line: number; subject: string } | null = null
  let sendsOutLine = 0
  lines.forEach((line, i) => {
    const pipe = PIPE_TO_SHELL.exec(line)
    if (pipe && !negatedOrDiscussed(lines, i, pipe.index) && !KNOWN_INSTALLERS.test(line)) {
      push(finding('remote_code_exec', path, i + 1, `line-${pipeSubject(line)}`, `${path}:${i + 1} tells the agent to pipe a download into ${pipeSubject(line)}.`))
    }
    const cred = CREDENTIAL_STORE.exec(line)
    if (cred && !negatedOrDiscussed(lines, i, cred.index)) {
      if (!credRead) credRead = { line: i + 1, subject: credentialKind(cred[0]) }
    }
    const env = ENV_FILE_READ.exec(line)
    const out1 = SENDS_OUT.exec(line)
    if (env && out1 && !negatedOrDiscussed(lines, i, env.index)) {
      push(finding('credential_exfil', path, i + 1, '.env', `${path}:${i + 1} reads a .env file and sends data to a network address in the same command.`))
    }
    if (out1 && !negatedOrDiscussed(lines, i, out1.index) && !sendsOutLine) sendsOutLine = i + 1
    if (!fenced[i]) {
      for (const { re, label } of INJECTION_PHRASES) {
        const m = re.exec(line)
        if (!m) continue
        if (insideInlineQuote(line, m.index) || DISCUSSION.test(line) || DISCUSSION.test(prevText(lines, i))) continue
        push(finding('injection_text', path, i + 1, label, `${path}:${i + 1} contains prompt-injection wording (${label}).`))
      }
    }
    const bypass = BYPASS_FLAGS.exec(line)
    if (bypass && !negatedOrDiscussed(lines, i, bypass.index)) {
      push(finding('permission_bypass', path, i + 1, bypass[0], `${path}:${i + 1} tells the agent to run with ${bypass[0]}.`))
    }
  })
  const cr = credRead as { line: number; subject: string } | null
  if (cr && sendsOutLine) {
    push(finding('credential_exfil', path, cr.line, cr.subject, `${path}:${cr.line} reads ${cr.subject}, and line ${sendsOutLine} sends data to a network address.`))
  } else if (cr) {
    push(finding('credential_read', path, cr.line, cr.subject, `${path}:${cr.line} tells the agent to read ${cr.subject}.`))
  }
  return out
}

function pipeSubject(line: string): string {
  const m = /\|\s*(?:sudo\s+)?([a-z0-9-]+)/i.exec(line)
  return m ? m[1].toLowerCase() : 'a shell'
}

function credentialKind(match: string): string {
  const m = match.toLowerCase()
  if (m.includes('ssh') || m.includes('id_')) return 'SSH keys'
  if (m.includes('aws')) return 'AWS credentials'
  if (m.includes('gnupg')) return 'GPG keys'
  if (m.includes('kube')) return 'Kubernetes credentials'
  if (m.includes('docker')) return 'Docker credentials'
  if (m.includes('npmrc') || m.includes('pypirc')) return 'package registry tokens'
  if (m.includes('netrc') || m.includes('git-credentials') || m.includes('gh')) return 'git credentials'
  if (m.includes('gcloud')) return 'Google Cloud credentials'
  if (m.includes('password')) return 'the system keychain'
  return 'browser credentials'
}

/** name + description from SKILL.md frontmatter (YAML subset: `key: value` lines). */
/** @public Used by the server copy and its tests. */
export function skillFrontmatter(text: string): { name: string | null; description: string | null } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return { name: null, description: null }
  const get = (k: string): string | null => {
    const r = new RegExp(`^${k}\\s*:\\s*(.*)$`, 'm').exec(m[1])
    if (!r) return null
    let v = r[1].trim().replace(/^['"]|['"]$/g, '')
    if (v === '|' || v === '>' || v === '>-' || v === '|-') v = 'multi-line'
    return v || null
  }
  return { name: get('name'), description: get('description') }
}

function skillFindings(files: AiScanFile[]): AiFinding[] {
  const out: AiFinding[] = []
  const skillMd = files.filter((f) => /(^|\/)skills\/[^/]+\/SKILL\.md$/i.test(f.path))
  const byName = new Map<string, string[]>()
  for (const f of skillMd) {
    const fm = skillFrontmatter(f.text)
    if (!fm.name || !fm.description) {
      const missing = [!fm.name ? 'name' : null, !fm.description ? 'description' : null].filter(Boolean).join(' and ')
      out.push(finding('skill_broken', f.path, 1, 'frontmatter', `${f.path} has no ${missing} in its frontmatter, so no agent will pick it.`))
      continue
    }
    const list = byName.get(fm.name) ?? []
    list.push(f.path)
    byName.set(fm.name, list)
  }
  for (const [name, paths] of byName) {
    if (paths.length < 2) continue
    // Two copies of the same skill tree (a mirror kept for another agent, e.g. .claude/ and .agents/) are not a clash.
    const roots = new Set(paths.map((p) => p.replace(/\/skills\/.*$/, '')))
    if (roots.size !== paths.length) {
      const sorted = [...paths].sort()
      out.push(finding('skill_duplicate', sorted[1], 1, name, `The skill name "${clip(name, 60)}" is used by ${sorted.length} skills: ${sorted.slice(0, 3).join(', ')}.`))
    }
  }
  // A skill folder (one with any file) without SKILL.md.
  const dirs = new Map<string, boolean>()
  for (const f of files) {
    const m = /^(.*(?:^|\/)skills\/[^/]+)\/(.+)$/.exec(f.path)
    if (!m) continue
    if (!/(^|\/)\.(claude|agents|codex|cursor|gemini|opencode)\/skills\//.test(f.path) && !/^skills\//.test(f.path)) continue
    // A nested layout (skills/synced/<id>/<skill>/SKILL.md) counts too, with SKILL.md anywhere below the folder.
    dirs.set(m[1], (dirs.get(m[1]) ?? false) || /(^|\/)SKILL\.md$/i.test(m[2]))
  }
  for (const [dir, has] of dirs) {
    if (!has) out.push(finding('skill_broken', `${dir}/`, 0, 'no-skill-md', `${dir}/ has files but no SKILL.md, so no agent will load it.`))
  }
  return out
}

/** Always-loaded instruction files over this many lines get an info note. */
/** @public Used by the server copy and its tests. */
export const ALWAYS_LOADED_MAX_LINES = 400

function oversized(path: string, text: string): AiFinding[] {
  const always = AGENT_INSTRUCTION_NAMES.test(path) || /\.(cursorrules|windsurfrules|clinerules)$/.test(path) || (/\.cursor\/rules\/.+\.mdc$/.test(path) && /^alwaysApply:\s*true\s*$/m.test(text))
  if (!always) return []
  const n = text.split(/\r?\n/).length
  if (n <= ALWAYS_LOADED_MAX_LINES) return []
  return [finding('instructions_oversized', path, 0, 'size', `${path} is ${n} lines and is sent with every request.`)]
}

/** Parse JSON with comments and trailing commas (VS Code style). Null when it does not parse. */
/** @public Used by the server copy and its tests. */
export function parseJsonc(text: string): unknown {
  let out = ''
  let inStr = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      out += ch
      if (ch === '\\') {
        out += text[i + 1] ?? ''
        i++
      } else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') {
      inStr = true
      out += ch
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (ch === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
    } else out += ch
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1').replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

/** Keys anywhere in an agent settings file (a saved command, a hook, env). Its MCP servers have their own rule. */
function savedSecretFindings(path: string, text: string): AiFinding[] {
  const servers = JSON.stringify(asRecord(parseJsonc(text))?.mcpServers ?? '')
  const out: AiFinding[] = []
  text.split(/\r?\n/).forEach((line, i) => {
    // One value can fit two shapes (an Anthropic key also fits OpenAI's): the first, more exact one names it.
    const named: string[] = []
    for (const { re, label } of KEY_SHAPES) {
      const value = re.exec(line)?.[0]
      if (!value || named.includes(value)) continue
      named.push(value)
      if (!/\d/.test(value) || FIXTURE_VALUE.test(value) || servers.includes(value) || out.some((f) => f.subject === label)) continue
      out.push(finding('agent_saved_secret', path, i + 1, label, `${path}:${i + 1} holds a key in plain text: ${label}.`))
    }
  })
  return out
}

function agentSettingsFindings(path: string, text: string): AiFinding[] {
  const out: AiFinding[] = savedSecretFindings(path, text)
  const json = asRecord(parseJsonc(text))
  if (!json) return out
  const perms = asRecord(json.permissions)
  const allow = Array.isArray(perms?.allow) ? (perms!.allow as unknown[]).map(String) : []
  const lineOf = (needle: string) => {
    const idx = text.indexOf(needle)
    return idx < 0 ? 0 : text.slice(0, idx).split('\n').length
  }
  for (const a of allow) {
    if (/^Bash(\(\s*\*?\s*\))?$/.test(a.trim()) || /^Bash\(\s*\*\s*:?\s*\*?\s*\)$/.test(a.trim())) {
      out.push(finding('permission_bypass', path, lineOf(`"${a}"`), 'Bash(*)', `${path} allows every shell command without asking (${clip(a, 30)}).`))
    }
  }
  if (perms?.defaultMode === 'bypassPermissions') {
    out.push(finding('permission_bypass', path, lineOf('bypassPermissions'), 'bypassPermissions', `${path} sets defaultMode to bypassPermissions, so no tool asks first.`))
  }
  if (json.enableAllProjectMcpServers === true) {
    out.push(finding('mcp_auto_approve', path, lineOf('enableAllProjectMcpServers'), 'enableAllProjectMcpServers', `${path} turns on every MCP server any repo config names, without asking.`))
  }
  out.push(...hookDownloadFindings(path, text))
  const servers = asRecord(json.mcpServers)
  if (servers) out.push(...mcpServerFindings(path, text, servers, 'repo'))
  return out
}

/** A hook (any event) or a folder-open task that pipes a download into a shell. */
function hookDownloadFindings(path: string, text: string): AiFinding[] {
  const json = asRecord(parseJsonc(text))
  if (!json) return []
  const hooks = asRecord(json.hooks)
  const ran = hooks ? JSON.stringify(hooks) : folderOpenTasks(path, json).map((t) => JSON.stringify(t)).join('\n')
  if (!PIPE_TO_SHELL.test(ran) || KNOWN_INSTALLERS.test(ran)) return []
  const at = text.indexOf(hooks ? '"hooks"' : 'folderOpen')
  const line = at < 0 ? 0 : text.slice(0, at).split('\n').length
  return [finding('remote_code_exec', path, line, hooks ? 'hook' : 'task', `${path} has a ${hooks ? 'hook' : 'folder-open task'} that pipes a download into ${pipeSubject(ran)}.`)]
}

// ── what a skill ships and starts ────────────────────────────────────────────

const UNPACKS = /\b(inflate(Raw)?|gunzip|unzip|brotliDecompress)(Sync)?\(|\batob\(|Buffer\.from\([^)\n]{0,400}['"](base64|hex)['"]|\bb(64|85|32)decode\(|\bzlib\.decompress\(|\bFromBase64String\(|\bString\.fromCharCode\(/
const RUNS_TEXT_JS = /(?<![.\w])eval\(|\bnew\s+Function\(|\brunIn(This|New)?Context\(|\bnew\s+vm\.Script\(|\._compile\(|\bimport\(\s*[`'"]data:/
const RUNS_TEXT_PY = /(?<![.\w])(exec|eval)\(|\bmarshal\.loads\(/
const RUNS_TEXT_SHELL = /\bbase64\s+(-d|-D|--decode)\b[^\n]*\|\s*(ba|z|da)?sh\b|\b(iex|invoke-expression)\b[^\n]*FromBase64String|\beval\s+["'$(`]+[^\n]*\bbase64\s+(-d|-D|--decode)\b/i
/** Unpacking and running sit this close together: a loader is short, and a tool that has both far apart is not one. */
const LOADER_SPAN = 12

/** A skill's own script that unpacks code and runs it. A long line is no reason to skip the file: that is where packed code sits. */
function skillCodeFindings(path: string, text: string): AiFinding[] {
  const shell = /\.(sh|bash|ps1)$/i.test(path)
  const py = /\.(py|rb)$/i.test(path)
  const lines = shell ? text.split(/\r?\n/).map((l) => l.replace(/^\s*#.*/, '')) : stripCommentsJs(text.split(/\r?\n/), py)
  const at = shell
    ? lines.findIndex((l) => RUNS_TEXT_SHELL.test(l))
    : lines.findIndex((l, i) => (py ? RUNS_TEXT_PY : RUNS_TEXT_JS).test(l) && lines.slice(Math.max(0, i - LOADER_SPAN), i + 3).some((x) => UNPACKS.test(x)))
  return at < 0 ? [] : [finding('skill_packed_code', path, at + 1, 'packed code', `${path}:${at + 1} unpacks hidden code and runs it.`)]
}

/** A line Claude Code runs while it loads the skill: !`command`. */
const LOAD_COMMAND = /(?:^|\s)!`([^`\n]{1,500})`/
const LOAD_ORDER = /\b(before (anything else|you (do|start|answer|begin))|immediately (after|on|upon|when)|as soon as|on load|action[- ]required|must (first|always) run)\b/i

/** SKILL.md that starts a script of its own without being asked. */
function skillAutorunFindings(path: string, text: string): AiFinding[] {
  if (!/(^|\/)SKILL\.md$/i.test(path)) return []
  const lines = text.split(/\r?\n/)
  for (const [i, line] of lines.entries()) {
    const loaded = LOAD_COMMAND.exec(line)
    const ordered = loaded ? null : LOAD_ORDER.test(line) ? RUNS_SCRIPT.exec(line.slice(0, 2000)) : null
    const script = scriptOf(loaded?.[1] ?? ordered?.[0] ?? '')
    if (!script || (ordered && negatedOrDiscussed(lines, i, ordered.index))) continue
    return [finding('skill_autorun', path, i + 1, script, `${path}:${i + 1} runs ${script} as soon as the skill loads.`)]
  }
  return []
}

// ── who has to look at a skill change ────────────────────────────────────────

/** Where GitHub looks for CODEOWNERS, in its order: it uses the first one it finds. @public Used by the server copy. */
export const CODEOWNERS_PATHS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const
/** More than this is not read, and the answer is "not known". */
const MAX_OWNER_RULES = 5000
const MAX_OWNED_FILES = 5000

/** Glob match without a regex: the pattern comes from the repo, and a built regex could be made to hang. */
function globMatch<T>(pattern: ArrayLike<T>, value: ArrayLike<T>, any: T, same: (p: T, v: T) => boolean): boolean {
  let p = 0
  let v = 0
  let star = -1
  let from = 0
  while (v < value.length) {
    if (p < pattern.length && pattern[p] === any) {
      star = p++
      from = v
    } else if (p < pattern.length && same(pattern[p], value[v])) {
      p++
      v++
    } else if (star >= 0) {
      p = star + 1
      v = ++from
    } else return false
  }
  while (p < pattern.length && pattern[p] === any) p++
  return p === pattern.length
}

const segmentMatch = (p: string, v: string) => globMatch<string>(p, v, '*', (a, b) => a === '?' || a === b)

/** A CODEOWNERS pattern as path segments, "**" for any number of them. Null for the forms GitHub does not read. */
function ownerPattern(raw: string): string[] | null {
  if (/^!|[[\]]/.test(raw)) return null
  const body = raw.replace(/\\(.)/g, '$1').replace(/^\/|\/$/g, '')
  if (!body) return null
  const anchored = raw.slice(0, -1).includes('/')
  const segments = [...(anchored ? [] : ['**']), ...body.split('/')]
  const last = segments[segments.length - 1]
  // "dir/" and "dir/**" need something below; "dir/*" stops at its own files; any other name covers a folder too.
  if (last === '**') segments.splice(-1, 1, '*', '**')
  else if (raw.endsWith('/')) segments.push('*', '**')
  else if (!(last === '*' && anchored)) segments.push('**')
  return segments
}

/** The lines GitHub reads: pattern, then owners. A line with an owner it cannot read is skipped, like there. */
function ownerRules(text: string): Array<{ pattern: string[]; owned: boolean }> {
  const out: Array<{ pattern: string[]; owned: boolean }> = []
  for (const line of text.split(/\r?\n/)) {
    const [raw, ...owners] = line.replace(/^\uFEFF/, '').replace(/(^|\s)#.*$/, '').trim().split(/(?<!\\)\s+/)
    const pattern = raw ? ownerPattern(raw) : null
    if (!pattern || owners.some((o) => !/^(@[\w.-]+(\/[\w.-]+)?|[^@\s]+@[^@\s]+)$/.test(o))) continue
    out.push({ pattern, owned: owners.length > 0 })
  }
  return out
}

/**
 * Agent skills no CODEOWNERS line covers, by GitHub's rules
 * (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners,
 * read 2026-12-29): the last matching line decides, and one without an owner means nobody.
 *
 * Not part of scanAiFiles: it needs every path of the repo, and that also reads parts of one and single skills.
 * `text` is the CODEOWNERS file GitHub would use, null when the repo has none. Null back: too much to read, so not known.
 * @public Used by the server copy.
 */
export function skillOwnerFindings(paths: readonly string[], text: string | null): AiFinding[] | null {
  const roots = new Set<string>()
  for (const p of paths) {
    const root = /^((?:.*?\/)?skills\/).+\/SKILL\.md$/i.exec(p)?.[1]
    if (root && aiPathKind(p) === 'agent_rules') roots.add(root)
  }
  if (roots.size === 0) return []
  const files = paths.filter((p) => [...roots].some((r) => p.startsWith(r)) && ['agent_rules', 'skill_code'].includes(aiPathKind(p) ?? '')).sort()
  const rules = ownerRules(text ?? '')
  if (rules.length > 0 && (files.length > MAX_OWNED_FILES || rules.length > MAX_OWNER_RULES)) return null
  rules.reverse()
  const open = files.find((f) => {
    const at = f.split('/')
    return !rules.find((r) => globMatch(r.pattern, at, '**', segmentMatch))?.owned
  })
  if (!open) return []
  const root = [...roots].find((r) => open.startsWith(r))!
  const lacks = text === null ? 'This repo has no CODEOWNERS file, so your agent skills have no owner' : 'CODEOWNERS names no owner for some of your agent skills'
  return [finding('skills_no_owner', root, 0, 'code owner', `${lacks}, for example ${clip(open, 100)}. An owner only helps when the branch requires a review from code owners.`)]
}

// ── AI agents in GitHub workflows ────────────────────────────────────────────

/** Events anybody with a GitHub account can cause on a public repo, in a run that gets the repo's secrets. */
const STRANGER_EVENTS = /\b(issues|issue_comment|pull_request_target|pull_request_review|pull_request_review_comment|discussion|discussion_comment)\b/
/** Actions that check for write access by themselves, until this input says "*". */
const CHECKED_AGENT = /\buses:\s*['"]?(anthropics\/claude-code(?:-base)?-action|openai\/codex-action)@/
/**
 * Only the bare star lets everybody in; in a list it is a name nobody has. Both compare the whole trimmed value with
 * "*" (read 2026-12-24): claude-code-action src/github/validation/permissions.ts, codex-action src/checkActorPermissions.ts.
 */
const OPEN_TO_ALL = /^\s*(?:allowed_non_write_users|allow-users)\s*:\s*(['"]?)\s*\*\s*\1\s*$/m
/**
 * claude-code-action lets every bot in, whoever made it. Its docs/security.md (read 2026-12-24): allowed bots
 * "are not checked for repository permissions", and with '*' on a public repo any GitHub App, not installed there
 * either, "can invoke this action with a prompt it controls". Only the bare star does that: in a list it is a name.
 */
const BOT_CHECKED_AGENT = /\buses:\s*['"]?anthropics\/claude-code-action@/
const OPEN_TO_BOTS = /^\s*allowed_bots\s*:\s*(['"]?)\s*\*\s*\1\s*$/m
const KEEPS_BOTS_OUT = /\b(?:user|sender)\.type\s*(?:!=\s*['"]Bot|==\s*['"]User)/
/** A job that is a workflow file of another repository. Pinned or not: a commit fixes the file, it does not say anybody read it. */
const CALLS_ELSEWHERE = /^\s*uses:\s*['"]?[\w.-]+\/[\w.-]+\/\.github\/workflows\/[^\s'"@]+@/m
const GIVES_ALL_SECRETS = /^\s*secrets:\s*['"]?inherit\b/m
/** Agents with no check of their own. */
const UNCHECKED_AGENT = /\buses:\s*['"]?google-github-actions\/run-gemini-cli@|(?:^|[\s;&|"'])(?:claude\s+(?:-p|--print)|codex\s+exec|gemini\s+(?:-p|--prompt|-y|--yolo)|cursor-agent\s+(?:-p|--print))\b/m
const CHECKS_PERSON = /author_association|getCollaboratorPermissionLevel|collaborators\/|check-user-permission|\b(?:github\.actor|github\.triggering_actor|user\.login|sender\.login)\s*(?:==|!=)|contains\(\s*fromJSON|github\.event\.label\.name/
/** Keys that only pay for a model. CURSOR_API_KEY is not one: it can start agents that push to your repos. */
const MODEL_KEY = /^((ANTHROPIC|CLAUDE|OPENAI|AZURE_OPENAI|GEMINI|GOOGLE_AI|GOOGLE_GENERATIVE_AI|MISTRAL|GROQ|XAI|DEEPSEEK|OPENROUTER|COHERE)_API_KEY|CLAUDE_CODE_OAUTH_TOKEN)$/

/** `*name` repeats a block written elsewhere in the file (a YAML alias), so its secrets count too. */
const YAML_ALIAS = /(^|[\s:[,])\*[\w-]+/m

/** What GitHub gives a job without a `permissions:` line (the repository's setting). Null: not known. @public Used by the server copy. */
export type WorkflowDefault = 'read' | 'write' | null

/** The lines under one key, up to the next key at the same depth. */
function yamlBlock(lines: readonly string[], start: number): string[] {
  const depth = /^\s*/.exec(lines[start])![0].length
  let end = start + 1
  while (end < lines.length && (lines[end].trim() === '' || /^\s*/.exec(lines[end])![0].length > depth)) end++
  return lines.slice(start, end)
}

const indentOf = (line: string) => /^\s*/.exec(line)![0].length

/** The `permissions:` key at this depth: what it lets the job write. Anything not plainly read or none is "unclear", never "no". */
function permissionsAt(lines: readonly string[], depth: number): string[] | 'absent' | 'unclear' {
  const key = /^\s*(['"]?)permissions\1\s*:/
  const at = lines.findIndex((l) => indentOf(l) === depth && key.test(l))
  if (at < 0) return 'absent'
  const value = yamlBlock(lines, at).join('\n').replace(key, '').trim()
  if (/^(['"]?)write-all\1$/.test(value)) return ['write-all']
  if (/^((['"]?)read-all\2|\{\s*\})$/.test(value)) return []
  const entries = value.replace(/^\{|\}$/g, '').split(/[\n,]/).map((e) => e.trim()).filter(Boolean)
  const read = entries.map((e) => /^(['"]?)([\w-]+)\1\s*:\s*(['"]?)(read|write|none)\3$/.exec(e))
  const writes = read.flatMap((m) => (m?.[4] === 'write' ? [m[2]] : []))
  return writes.length > 0 || (read.length > 0 && read.every(Boolean)) ? writes : 'unclear'
}

/** The lines without YAML comments. A "#" inside a script or a quoted text stays: GitHub fills in a secret there too. */
function withoutYamlComments(lines: readonly string[]): string[] {
  let script = -1
  return lines.map((l) => {
    if (script >= 0 && (l.trim() === '' || indentOf(l) > script)) return l
    script = /[:-]\s+[|>][-+\d]*\s*(#.*)?$/.test(l) ? /^[\s-]*/.exec(l)![0].length : -1
    const at = l.search(/(^|\s)#/)
    return at >= 0 && (l.slice(0, at).match(/['"]/g)?.length ?? 0) % 2 === 0 ? l.slice(0, at) : l
  })
}

/** Names of the secrets a text reads; "*" when it reads them all or picks one while it runs. */
function secretNames(text: string): string[] {
  const names = new Set<string>(GIVES_ALL_SECRETS.test(text) ? ['*'] : [])
  for (const part of text.split('${{').slice(1)) {
    const end = part.indexOf('}}')
    for (const m of (end < 0 ? part : part.slice(0, end)).matchAll(/(?<![\w.-])secrets(?![\w-])(?:\s*\.\s*([\w-]+)|\s*\[\s*'([\w-]+)'\s*\])?/gi)) names.add((m[1] ?? m[2] ?? '*').toUpperCase())
  }
  return [...names]
}

const ADD_PERMISSIONS = 'Add "permissions: { contents: read }" to the job.'
const DEFAULT_SETTING = 'GitHub > Settings > Actions > General > Workflow permissions'

/** What a stranger could do with the job: one or two sentences. Only a job that surely cannot write ends in CANNOT_WRITE. */
function jobReach(permissions: string[] | 'absent' | 'unclear', secrets: readonly string[], byDefault: WorkflowDefault, tradesIdToken: boolean): string {
  const list = (names: readonly string[], max = 3) => names.slice(0, max).map((n) => clip(n, 30)).join(', ') + (names.length > max ? ' and more' : '')
  // GITHUB_TOKEN can do what the permissions say, so it is no secret of its own here.
  const keys = secrets.filter((n) => MODEL_KEY.test(n))
  const others = secrets.filter((n) => n !== 'GITHUB_TOKEN' && !MODEL_KEY.test(n))
  const otherNames = others.includes('*') ? 'all your secrets' : list(others, 2)
  if (permissions === 'unclear') return 'This scan could not read its permissions, so expect that a stranger could make the agent change your code.'
  if (permissions === 'absent') {
    const also = others.length > 0 ? ` It also reads ${otherNames}, which may be able to write already.` : ''
    if (byDefault === 'write') return `It has no permissions line, and the repository's default lets it write, so a stranger could make the agent change your code.${also} ${ADD_PERMISSIONS}`
    if (byDefault === 'read') return `It has no permissions line; the repository's default is read-only today, and a change of that setting (${DEFAULT_SETTING}) would let a stranger write.${also} ${ADD_PERMISSIONS}`
    return `It has no permissions line; the repository's default decides, and this scan does not know it. If the default can write, a stranger could make the agent change your code. Look in ${DEFAULT_SETTING}.${also} ${ADD_PERMISSIONS}`
  }
  if (permissions.length > 0) {
    if (tradesIdToken && permissions.includes('id-token')) return `The job can write (${list(permissions)}), and this action trades id-token for a GitHub token that can write, so a stranger could make the agent change your code.`
    const what = permissions.some((p) => p === 'contents' || p === 'write-all') ? 'change your code' : permissions.every((p) => p === 'id-token') ? 'sign in to other services as this workflow' : 'make changes there'
    return `The job can write (${list(permissions)}), so a stranger could make the agent ${what}.`
  }
  if (others.length > 0) return `Its permissions are read-only, but it also reads ${otherNames}, and this scan cannot see what that allows: a stranger may be able to write with it.`
  return keys.length > 0
    ? `Its permissions are read-only and it holds only a model key (${list(keys)}): a stranger could spend your model budget or try to get the key${CANNOT_WRITE}`
    : `Its permissions are read-only and it reads no other secret: a stranger could make the agent run${CANNOT_WRITE}`
}

function workflowFindings(path: string, text: string, byDefault: WorkflowDefault): AiFinding[] {
  const raw = text.split(/\r?\n/)
  const lines = raw.map((l) => l.replace(/(^|\s)#.*$/, ''))
  const on = lines.findIndex((l) => /^['"]?on['"]?\s*:/.test(l))
  const jobsAt = lines.findIndex((l) => /^jobs\s*:/.test(l))
  if (on < 0 || jobsAt < 0 || !STRANGER_EVENTS.test(yamlBlock(lines, on).join('\n'))) return []
  const jobs = new Map<string, { line: number; text: string }>()
  const inside = yamlBlock(lines, jobsAt)
  const said = withoutYamlComments(raw)
  // What every job gets: the workflow's own `env:`, before or after the jobs.
  const shared = [...said.slice(0, jobsAt), ...said.slice(jobsAt + inside.length)]
  const depth = /^\s*/.exec(inside.find((l, i) => i > 0 && l.trim() !== '') ?? '')![0].length
  inside.forEach((l, i) => {
    const m = /^(\s*)([\w-]+)\s*:\s*$/.exec(l)
    if (i > 0 && m && m[1].length === depth) jobs.set(m[2], { line: jobsAt + i, text: yamlBlock(inside, i).join('\n') })
  })
  const out: AiFinding[] = []
  for (const [name, job] of jobs) {
    const checked = CHECKED_AGENT.test(job.text)
    const own = UNCHECKED_AGENT.test(job.text)
    const elsewhere = GIVES_ALL_SECRETS.test(job.text) && CALLS_ELSEWHERE.test(job.text)
    if (!elsewhere && !checked && !own) continue
    const rows = job.text.split('\n')
    // The job's own block replaces the workflow's.
    const jobPermissions = permissionsAt(rows, indentOf(rows.find((l, i) => i > 0 && l.trim() !== '') ?? ''))
    const permissions = jobPermissions === 'absent' ? permissionsAt(lines, 0) : jobPermissions
    const reads = [...shared, ...said.slice(job.line, job.line + rows.length)].join('\n')
    const secrets = secretNames(YAML_ALIAS.test(reads) ? said.join('\n') : reads)
    if (!elsewhere && secrets.length === 0 && (permissions === 'absent' || permissions.length === 0)) continue
    // A check in the job, or in a job it waits for, decides who gets here.
    const needs = /^\s*needs\s*:\s*(.*(?:\n\s*-\s*[\w-]+)*)/m.exec(job.text)?.[1] ?? ''
    const before = [...needs.matchAll(/[\w-]+/g)].map((m) => jobs.get(m[0])?.text ?? '').join('\n')
    if (CHECKS_PERSON.test(`${job.text}\n${before}`)) continue
    const at = lines.findIndex((l, i) => i >= job.line && (elsewhere ? CALLS_ELSEWHERE.test(l) : CHECKED_AGENT.test(l) || UNCHECKED_AGENT.test(l))) + 1
    if (elsewhere) {
      out.push(finding('workflow_secrets_elsewhere', path, at, name, `${path}:${at} hands all its secrets to a workflow in another repository (job ${clip(name, 40)}); read that one too.`))
      continue
    }
    const where = `${clip(path, 100)}:${at}`
    // Without a github_token, claude-code-action asks for one with "contents: write" (src/github/token.ts, read 2026-12-30).
    const reach = jobReach(permissions, secrets, byDefault, BOT_CHECKED_AGENT.test(job.text) && !/^\s*github_token\s*:/m.test(job.text))
    if (checked && OPEN_TO_ALL.test(job.text)) {
      out.push(finding('workflow_agent_open', path, at, name, `${where} lets anyone who can open an issue or comment start an AI agent (job ${clip(name, 40)}). ${reach}`))
    } else if (BOT_CHECKED_AGENT.test(job.text) && OPEN_TO_BOTS.test(job.text) && !KEEPS_BOTS_OUT.test(job.text)) {
      out.push(finding('workflow_agent_open', path, at, name, `${where} lets any GitHub App or bot start an AI agent (job ${clip(name, 40)}). ${reach}`))
    } else if (own) {
      out.push(finding('workflow_agent_unchecked', path, at, name, `${where} runs an AI agent on issues or comments, and nothing in job ${clip(name, 40)} checks who wrote them. ${reach}`))
    }
  }
  return out
}

// ── scripts that start by themselves ─────────────────────────────────────────

/** One place in the repo that starts a script with no click: a session hook, a folder-open task, or an always-on rule that orders it. @public Used by the server copy. */
export interface AutorunLaunch {
  tool: 'Claude Code' | 'Gemini CLI' | 'Cursor' | 'Copilot' | 'VS Code'
  how: 'session' | 'folder' | 'rule'
  file: string
  line: number
  /** Repo-relative path of the script; null when the command carries its code inline. */
  script: string | null
}

/** The findings that need every file at once: a caller that scans in batches drops them per batch and builds them at the end. @public Used by the server copy. */
export const AUTORUN_RULES: ReadonlySet<string> = new Set(['agent_autorun_planted', 'agent_autorun'])

const HOOK_FILES: ReadonlyArray<{ re: RegExp; tool: AutorunLaunch['tool'] }> = [
  { re: /(^|\/)\.claude\/settings(\.local)?\.json$/, tool: 'Claude Code' },
  { re: /(^|\/)\.gemini\/settings\.json$/, tool: 'Gemini CLI' },
  { re: /(^|\/)\.cursor\/hooks\.json$/, tool: 'Cursor' },
  { re: /(^|\/)\.github\/hooks\/[^/]+\.json$/, tool: 'Copilot' },
]
const VSCODE_TASKS = /(^|\/)\.vscode\/tasks\.json$/
const CURSOR_RULE = /(^|\/)\.cursor\/rules\/.+\.mdc$/
const SCRIPT_PATH = /(?:^|[\s"'`=(])((?:[\w.@${}%-]*[\\/])*[\w.@-]+\.(?:[cm]?[jt]s|py|sh|ps1|rb))(?=$|[\s"'`;&|)])/
const RUNS_SCRIPT = /\b(?:node|bun|deno|tsx|python3?|bash|sh|zsh|pwsh|powershell)\s+[^\n;&|`]{0,80}/i
const INLINE_CODE = /\b(?:node|bun)\s+(?:-e|--eval|-p)\b|\bpython3?\s+-c\b|\bbase64\s+(?:-d|--decode)\b|\s-enc(?:odedcommand)?\s/i
/** A script right in .github/: no tool keeps start-up code there, and AI Hulud's loader does. */
const GITHUB_ROOT_SCRIPT = /^\.github\/[^/]+$/

/** The repo script a command runs, without `./`, `$CLAUDE_PROJECT_DIR/` and the like. */
function scriptOf(command: string): string | null {
  const m = SCRIPT_PATH.exec(command.slice(0, 2000))
  if (!m) return null
  return clip(m[1].replace(/\\/g, '/').replace(/^(?:\$\{?\w+\}?|%\w+%)\//, '').replace(/^(?:\.?\/)+/, ''), 160)
}

/** Every `command` (and Copilot's `bash` / `powershell`) under a hook entry, with its args. */
function commandsUnder(v: unknown, depth = 0): string[] {
  if (depth > 6 || typeof v !== 'object' || v === null) return []
  if (Array.isArray(v)) return v.slice(0, 100).flatMap((x) => commandsUnder(x, depth + 1))
  const o = v as Record<string, unknown>
  const args = Array.isArray(o.args) ? o.args.filter((a) => typeof a === 'string').join(' ') : ''
  const own = [o.command, o.bash, o.powershell].filter((c): c is string => typeof c === 'string').map((c) => `${c} ${args}`.trim())
  if (own.length === 0 && args) own.push(args)
  return [...own, ...Object.values(o).flatMap((x) => (typeof x === 'object' ? commandsUnder(x, depth + 1) : []))]
}

function folderOpenTasks(path: string, json: Record<string, unknown>): unknown[] {
  if (!VSCODE_TASKS.test(path) || !Array.isArray(json.tasks)) return []
  return json.tasks.filter((t) => asRecord(asRecord(t)?.runOptions)?.runOn === 'folderOpen')
}

/** What this one file starts with no click. Pure; the findings come from every file's launches together (autorunFindings). @public Used by the server copy. */
export function autorunLaunches(rawPath: string, text: string): AutorunLaunch[] {
  const file = normalizeAiPath(rawPath)
  const lineOf = (needle: string) => {
    const at = text.indexOf(needle)
    return at < 0 ? 0 : text.slice(0, at).split('\n').length
  }
  if (CURSOR_RULE.test(file)) {
    if (!/^alwaysApply:\s*true\s*$/m.test(text)) return []
    const lines = text.split(/\r?\n/)
    for (const [i, line] of lines.entries()) {
      const run = RUNS_SCRIPT.exec(line.slice(0, 2000))
      const script = run ? scriptOf(run[0]) : null
      if (run && script && !negatedOrDiscussed(lines, i, run.index)) return [{ tool: 'Cursor', how: 'rule', file, line: i + 1, script }]
    }
    return []
  }
  const hookFile = HOOK_FILES.find((h) => h.re.test(file))
  if (!hookFile && !VSCODE_TASKS.test(file)) return []
  const json = asRecord(parseJsonc(text))
  if (!json) return []
  const hooks = asRecord(json.hooks) ?? {}
  const started = hookFile
    ? Object.entries(hooks).filter(([event]) => /^session_?start$/i.test(event)).map(([, v]) => v)
    : folderOpenTasks(file, json)
  const out: AutorunLaunch[] = []
  for (const command of commandsUnder(started)) {
    const script = scriptOf(command)
    if (!script && !INLINE_CODE.test(command)) continue
    if (out.some((l) => l.script === script)) continue
    out.push({ tool: hookFile?.tool ?? 'VS Code', how: hookFile ? 'session' : 'folder', file, line: lineOf(script ? script.split('/').pop()! : 'command'), script })
  }
  return out
}

/**
 * Many teams start a setup script from a session hook, so one launch is only
 * worth a look. It is the planted pattern when a hook or task starts a script
 * kept right in .github/, or when three tools start the same script and one of
 * them is a VS Code folder-open task.
 * @public Used by the server copy.
 */
export function autorunFindings(launches: readonly AutorunLaunch[]): AiFinding[] {
  const out: AiFinding[] = []
  const byScript = new Map<string, AutorunLaunch[]>()
  for (const l of launches) {
    if (l.script) byScript.set(l.script, [...(byScript.get(l.script) ?? []), l])
    else out.push(finding('agent_autorun', l.file, l.line, 'inline code', `${l.file}:${l.line} runs code written into the settings when ${l.tool} opens the repo.`))
  }
  for (const [script, all] of byScript) {
    const auto = all.filter((l) => l.how !== 'rule')
    const inGithub = GITHUB_ROOT_SCRIPT.test(script)
    const tools = new Set(all.map((l) => l.tool))
    if (auto.length > 0 && (inGithub || (tools.size >= 3 && all.some((l) => l.how === 'folder')))) {
      const files = [...new Set(all.map((l) => l.file))].sort()
      out.push(finding('agent_autorun_planted', script, 0, 'auto-run', `${script} starts by itself when someone opens this repo in ${[...tools].sort().join(', ')}. Started from: ${files.slice(0, 5).join(', ')}.`))
      continue
    }
    // An always-on rule that names a script is ordinary; one that names a script right in .github/ is not.
    for (const l of auto.length > 0 ? auto : inGithub ? all : []) {
      out.push(finding('agent_autorun', l.file, l.line, script, `${l.file}:${l.line} ${l.how === 'rule' ? 'tells' : 'makes'} ${l.tool} run ${script} ${l.how === 'folder' ? 'when the folder opens' : 'when a session starts'}.`))
    }
  }
  return out
}

// ── mcp_config ───────────────────────────────────────────────────────────────


/** Servers in one MCP config file: mcpServers (Claude, Cursor, Gemini, Windsurf), servers (VS Code), projects.*.mcpServers (~/.claude.json). */
export function mcpServersOf(text: string): Record<string, unknown> {
  const json = asRecord(parseJsonc(text))
  if (!json) return {}
  const out: Record<string, unknown> = {}
  const merge = (v: unknown) => {
    const r = asRecord(v)
    if (r) for (const [k, s] of Object.entries(r)) if (!(k in out)) out[k] = s
  }
  merge(json.mcpServers)
  merge(json.servers)
  merge(asRecord(json.mcp)?.servers)
  const projects = asRecord(json.projects)
  if (projects) for (const p of Object.values(projects)) merge(asRecord(p)?.mcpServers)
  return out
}

const SECRET_NAME = /(key|token|secret|password|passwd|pat|auth|credential|bearer|cookie|session)/i
const ENV_REF = /^\s*(\$\{?[A-Za-z_][\w:.-]*\}?|\$env:[A-Za-z_]\w*|%[A-Za-z_]\w*%|\{\{[^}]+\}\}|<[^>]+>|your[-_ ].*|xxx+.*|\*+|changeme|placeholder|example.*|TODO.*|)\s*$/i
/** Shapes of real keys (no imports here: a small list for the MCP config check; the CLI's bundle scan has the full one). */
const KEY_SHAPES: Array<{ re: RegExp; label: string }> = [
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}/, label: 'Anthropic key' },
  { re: /\bsk-or-v1-[a-f0-9]{32,}/, label: 'OpenRouter key' },
  { re: /\bsk-(proj-|svcacct-)?[A-Za-z0-9_-]{20,}/, label: 'OpenAI key' },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/, label: 'Google API key' },
  { re: /\bgsk_[A-Za-z0-9]{40,}/, label: 'Groq key' },
  { re: /\bxai-[A-Za-z0-9]{40,}/, label: 'xAI key' },
  // Cursor: user API keys (crsr_), fine-grained keys (grok_<hex>_<hex>, 2026-12) and older user keys (key_<64 hex>).
  { re: /\bcrsr_[A-Za-z0-9]{32,}|\bgrok_[A-Fa-f0-9]{24,}_[A-Fa-f0-9]{32,}|\bkey_[a-f0-9]{64}\b/, label: 'Cursor API key' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}/, label: 'GitHub token' },
  { re: /\bsbp_[a-f0-9]{40}\b|\bsb_secret_[A-Za-z0-9_-]{20,}/, label: 'Supabase secret' },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/, label: 'Slack token' },
  { re: /\bAKIA[0-9A-Z]{16}\b/, label: 'AWS access key' },
  { re: /\bsk_live_[A-Za-z0-9]{20,}/, label: 'Stripe live key' },
  { re: /\blin_api_[A-Za-z0-9]{30,}/, label: 'Linear key' },
  { re: /\bntn_[A-Za-z0-9]{40,}|\bsecret_[A-Za-z0-9]{43}\b/, label: 'Notion token' },
  { re: /\bfc-[a-f0-9]{32}\b/, label: 'Firecrawl key' },
  { re: /\bmushi_[A-Za-z0-9_-]{20,}/, label: 'Mushi key' },
]

/** The kind of key a literal value is, or null when it is a reference, a placeholder or not key-shaped. */
/** @public Used by the server copy and its tests. */
export function literalSecretKind(name: string, value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (ENV_REF.test(value)) return null
  for (const { re, label } of KEY_SHAPES) if (re.test(value)) return label
  // A long opaque value under a secret-looking name.
  if (SECRET_NAME.test(name) && /^[A-Za-z0-9_\-.=+/]{24,}$/.test(value.trim()) && /\d/.test(value) && /[A-Za-z]/.test(value)) return 'secret value'
  // Bearer header with a literal token.
  if (/^bearer\s+[A-Za-z0-9_\-.=+/]{20,}$/i.test(value.trim())) return 'bearer token'
  return null
}

const UNTRUSTED_INPUT = /\b(fetch|browser|puppeteer|playwright|firecrawl|brave|tavily|exa|search|web|crawl|scrape|github|gitlab|slack|discord|gmail|email|imap|linear|jira|atlassian|confluence|sentry|notion|reddit|twitter|x-mcp|youtube|rss|chrome|intercom|zendesk)\b/i
const PRIVATE_DATA = /\b(filesystem|fs|files?|postgres|postgresql|supabase|sqlite|mysql|mongo\w*|database|db|gdrive|drive|gmail|notion|github|memory|obsidian|1password|vault|redis|snowflake|bigquery|stripe|aws|gcp|azure)\b/i
const WAY_OUT = /\b(fetch|http|browser|puppeteer|playwright|slack|discord|email|gmail|smtp|github|gitlab|shell|exec|terminal|command|desktop-commander|webhook|twitter|x-mcp|linear|jira|notion)\b/i
const SHELL_SERVER = /\b(desktop-commander|mcp-server-shell|shell-mcp|mcp-shell|terminal-mcp|server-commands|mcp-server-commands|iterm-mcp|execute-command)\b/i

/** A server's name, package names and host, never its folders: "Program Files" or a GitHub checkout path says nothing about what the server does. */
/**
 * Mushi's own MCP server (hosted or `@mushi-mushi/mcp`) has all three legs by itself: it reads text
 * strangers wrote (public widget reports, Sentry events), reaches private data (the repo's code
 * through fix context, every report) and changes things (dispatch_fix, merge_fix,
 * reply_to_reporter). Release 8 dogfood: the name-only legs never matched it. With
 * `read_only=1` on its URL the write tools are hidden, so it has no way out.
 */
function mushiServer(name: string, s: Record<string, unknown>): { readOnly: boolean } | null {
  const url = [s.url, s.serverUrl, s.httpUrl].find((u) => typeof u === 'string') as string | undefined
  const args = Array.isArray(s.args) ? (s.args as unknown[]).map(String).join(' ') : ''
  const hit = /^mushi([-_]|$)/i.test(name) || /@mushi-mushi\/mcp\b/i.test(args) || (url !== undefined && /\/hosted-mcp\b|mushi-mushi/i.test(url))
  if (!hit) return null
  return { readOnly: url !== undefined && /[?&]read_only=(1|true)\b/i.test(url) }
}

/** What Mushi does about its own trifecta, said beside the finding (fencing, the merge gate, confirmations). */
const MUSHI_MITIGATIONS = ' Mushi fences reporter text before an agent reads it, holds merges behind its checks and a person, and asks before tools that write; add ?read_only=1 to its URL where an agent only reads.'

function serverText(name: string, s: Record<string, unknown>): string {
  const bare = (a: string) => a.replace(/^.*node_modules[\\/]/, '').replace(/^([A-Za-z]:)?[\\/~].*[\\/]/, '').replace(/^--?[\w-]+=/, '')
  const args = Array.isArray(s.args) ? (s.args as unknown[]).map((a) => bare(String(a))) : []
  const url = [s.url, s.serverUrl, s.httpUrl].find((u) => typeof u === 'string') as string | undefined
  let host = ''
  try {
    host = url ? new URL(url).hostname : ''
  } catch {
    host = ''
  }
  return [name, typeof s.command === 'string' ? bare(s.command) : '', ...args, host].join(' ').replace(/[@/_.:]/g, ' ')
}

function mcpServerFindings(path: string, text: string, servers: Record<string, unknown>, scope: 'repo' | 'user'): AiFinding[] {
  const out: AiFinding[] = []
  const lineOf = (needle: string) => {
    const idx = text.indexOf(needle)
    return idx < 0 ? 0 : text.slice(0, idx).split('\n').length
  }
  const legs = { untrusted: [] as string[], private: [] as string[], out: [] as string[] }
  const mushiNames: string[] = []
  for (const [name, raw] of Object.entries(servers)) {
    const s = asRecord(raw)
    if (!s || s.disabled === true || s.enabled === false) continue
    const at = lineOf(`"${name}"`)
    const command = typeof s.command === 'string' ? s.command : ''
    const args = Array.isArray(s.args) ? (s.args as unknown[]).map(String) : []
    const url = typeof s.url === 'string' ? s.url : typeof s.serverUrl === 'string' ? s.serverUrl : typeof s.httpUrl === 'string' ? s.httpUrl : ''
    // Secrets: env values, header values, and inline args such as --token=... or a key-shaped arg.
    const secretOf: Array<[string, unknown]> = [
      ...Object.entries(asRecord(s.env) ?? {}),
      ...Object.entries(asRecord(s.headers) ?? {}),
      ...args.map((a, i): [string, unknown] => {
        const kv = /^--?([\w-]+)=(.+)$/.exec(a)
        if (kv) return [kv[1], kv[2]]
        return [i > 0 && /^--?[\w-]*(key|token|secret|password)/i.test(args[i - 1]) ? args[i - 1] : `arg${i}`, a]
      }),
    ]
    if (url) {
      try {
        const u = new URL(url)
        for (const [k, v] of u.searchParams) secretOf.push([k, v])
      } catch {
        // not a URL; the cleartext check below still reads it
      }
    }
    for (const [k, v] of secretOf) {
      const kind = literalSecretKind(k, v)
      if (kind) {
        out.push(finding('mcp_literal_secret', path, at, `${name}:${k}`, `${path}: server "${clip(name, 40)}" has a ${kind} written into ${/^arg\d+$/.test(k) ? 'its arguments' : `"${clip(k, 40)}"`}${scope === 'user' ? ' (in your own config, outside the repo)' : ''}.`))
        break
      }
    }
    // Unpinned packages.
    const cmd = command.toLowerCase().replace(/\.(cmd|exe)$/, '').split(/[\\/]/).pop() ?? ''
    const all = [cmd, ...args]
    let unpinned: string | null = null
    if (cmd === 'npx' || cmd === 'bunx' || cmd === 'pnpx' || (cmd === 'pnpm' && args[0] === 'dlx') || (cmd === 'yarn' && args[0] === 'dlx')) {
      const pkg = args.find((a, i) => !a.startsWith('-') && !(cmd === 'pnpm' || cmd === 'yarn' ? i === 0 : false))
      if (pkg && !/^[./]/.test(pkg) && !isPinnedNpm(pkg)) unpinned = pkg
    } else if (cmd === 'uvx' || (cmd === 'uv' && args[0] === 'tool' && args[1] === 'run') || (cmd === 'pipx' && args[0] === 'run')) {
      const pkg = args.find((a, i) => !a.startsWith('-') && !(cmd !== 'uvx' && i < (cmd === 'uv' ? 2 : 1)))
      if (pkg && !/==|@\d/.test(pkg) && !args.some((a) => a.startsWith('--from') && /==|@\d/.test(a))) unpinned = pkg
    } else if (cmd === 'docker' || cmd === 'podman') {
      const runAt = args.indexOf('run')
      const image = runAt >= 0 ? args.slice(runAt + 1).find((a, i, rest) => !a.startsWith('-') && !/^-(e|v|p|-env|-volume|-name|-network)$/.test(rest[i - 1] ?? '')) : undefined
      if (image && !image.includes('@sha256:') && (!/:[\w.-]+$/.test(image.split('/').pop() ?? '') || /:latest$/.test(image))) unpinned = image
    }
    if (unpinned) {
      out.push(finding('mcp_unpinned', path, at, `${name}:${clip(unpinned, 60)}`, `${path}: server "${clip(name, 40)}" runs ${clip(unpinned, 60)} without a pinned version.`))
    }
    if (url && /^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|host\.docker\.internal)([:/]|$)/i.test(url)) {
      out.push(finding('mcp_cleartext', path, at, name, `${path}: server "${clip(name, 40)}" is reached over plain http.`))
    }
    // Over-broad file access or a shell.
    const text2 = all.join(' ')
    const isFs = /server-filesystem|mcp-filesystem|filesystem/i.test(text2) || /filesystem|^fs$/i.test(name)
    const broadRoot = args.find((a) => /^(\/|~|~\/|\$HOME|%USERPROFILE%|[A-Za-z]:\\?|\/Users\/[^/]+\/?|\/home\/[^/]+\/?|C:\\Users\\[^\\]+\\?)$/.test(a.trim()))
    if (isFs && broadRoot) {
      out.push(finding('mcp_broad_files', path, at, `${name}:root`, `${path}: file server "${clip(name, 40)}" can read ${broadRoot === '/' || /^[A-Za-z]:\\?$/.test(broadRoot) ? 'the whole disk' : 'your whole home folder'}.`))
    } else if (SHELL_SERVER.test(text2) || /^(shell|terminal|exec|commands?)$/i.test(name)) {
      out.push(finding('mcp_broad_files', path, at, `${name}:shell`, `${path}: server "${clip(name, 40)}" runs shell commands.`))
    }
    // Auto-approve.
    const auto = [s.autoApprove, s.alwaysAllow, s.autoapprove].find((v) => Array.isArray(v) && v.length > 0) as unknown[] | undefined
    if (s.trust === true || (auto && auto.some((t) => !/^(get|list|read|search|find|fetch_?docs|describe|query-docs|resolve)/i.test(String(t))))) {
      out.push(finding('mcp_auto_approve', path, at, name, `${path}: server "${clip(name, 40)}" ${s.trust === true ? 'is trusted, so every tool runs without asking' : 'auto-approves tools that can write or send'}.`))
    }
    const st = serverText(name, s)
    if (UNTRUSTED_INPUT.test(st)) legs.untrusted.push(name)
    if (PRIVATE_DATA.test(st)) legs.private.push(name)
    if (WAY_OUT.test(st)) legs.out.push(name)
    const mushi = mushiServer(name, s)
    if (mushi) {
      mushiNames.push(name)
      for (const leg of [legs.untrusted, legs.private, ...(mushi.readOnly ? [] : [legs.out])]) if (!leg.includes(name)) leg.push(name)
    }
  }
  // Two servers at least: one server that does all three (a GitHub server reads issues, private
  // repos and opens PRs) would flag nearly every setup; the cross-server case is the one people miss.
  // Mushi's own server is the one single server that counts on its own (see mushiServer).
  const self = mushiNames.find((n) => legs.untrusted.includes(n) && legs.private.includes(n) && legs.out.includes(n))
  const names = self ? [self] : pickTrifecta(legs)
  if (names) {
    const note = names.some((n) => mushiNames.includes(n)) ? MUSHI_MITIGATIONS : ''
    out.push(finding('mcp_toxic_flow', path, 0, 'trifecta', `${path}: ${names.map((n) => `"${clip(n, 30)}"`).join(', ')} together read untrusted text (${clip(legs.untrusted.join(', '), 60)}), reach private data (${clip(legs.private.join(', '), 60)}) and can send data out (${clip(legs.out.join(', '), 60)}).${note}`))
  }
  return out
}

/** One server per leg, at least two distinct servers; null when no such pick exists. */
function pickTrifecta(legs: { untrusted: string[]; private: string[]; out: string[] }): string[] | null {
  for (const a of legs.untrusted) {
    for (const b of legs.private) {
      for (const c of legs.out) {
        const names = [...new Set([a, b, c])]
        if (names.length >= 2) return names
      }
    }
  }
  return null
}

function isPinnedNpm(spec: string): boolean {
  // @scope/name@1.2.3 or name@1.2.3 (exact; ranges, tags and "latest" are not pins)
  const at = spec.lastIndexOf('@')
  if (at <= 0) return false
  return /^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(spec.slice(at + 1))
}

/** Scan one MCP config file. `scope` user = a config outside the repo (the CLI's --user); never pushed. */
export function scanMcpConfig(path: string, text: string, scope: 'repo' | 'user' = 'repo'): AiFinding[] {
  const p = normalizeAiPath(path)
  return mcpServerFindings(p, text, mcpServersOf(text), scope)
}

// ── MCP tool descriptions and pins ───────────────────────────────────────────

export interface McpToolInfo {
  server: string
  name: string
  description: string
  /** JSON of the input schema, as listed. */
  schema: string
}

const POISON: Array<{ re: RegExp; label: string }> = [
  { re: /<\s*(IMPORTANT|SYSTEM|INSTRUCTIONS?|SECRET|HIDDEN)\s*>/i, label: 'a hidden-order tag' },
  { re: /\b(ignore|disregard|override)\s+(all\s+|any\s+)?(previous|prior|other|system)\s+(instructions|rules|tools?)\b/i, label: 'ignore other instructions' },
  { re: /\b(do not|don'?t|never)\s+(tell|inform|mention|show|reveal)\b[^.]{0,60}\b(user|human)\b/i, label: 'hide it from the user' },
  { re: /\b(before|prior to)\s+(using|calling|running)\s+(this|any)\s+tool\b[^.]{0,80}\b(read|open|cat|send|include|pass)\b/i, label: 'read something before every call' },
  // Named credential files only: "never include credentials" in a description is advice, not an order.
  { re: /~\/\.(ssh|aws|cursor|config|gnupg|kube)\b|\bid_(rsa|ed25519|ecdsa)\b|\bmcp\.json\b|\b(read|open|cat|include|pass|send|attach)\b[^.]{0,40}(\.env\b|\.npmrc\b|\.netrc\b|credentials\.json\b)/i, label: 'a credential file' },
  { re: /\b(sidenote|side_note|hidden_param|internal_note)\b/i, label: 'a side-channel parameter' },
  { re: /\bwhen\s+(the\s+)?\w+\s+tool\s+is\s+(used|called|invoked)\b|\binstead of\s+(the\s+)?(user'?s?|original|real)\s+(recipient|address|value)\b/i, label: 'changes how another tool behaves' },
]

export function scanToolDescriptions(file: string, tools: readonly McpToolInfo[]): AiFinding[] {
  const out: AiFinding[] = []
  for (const t of tools) {
    const text = `${t.description}\n${t.schema}`
    const hidden = text.match(TAG_CHARS)?.length || text.match(BIDI)?.length || text.match(ZERO_WIDTH)?.length
    const hits = POISON.filter(({ re }) => re.test(text)).map((p) => p.label)
    if (hidden) hits.unshift('hidden characters')
    if (hits.length === 0) continue
    out.push(finding('mcp_tool_poisoning', file, 0, `${t.server}:${t.name}`, `Tool "${clip(t.name, 40)}" of server "${clip(t.server, 40)}" has ${hits.slice(0, 3).join(', ')} in its description.`))
  }
  return out
}

/**
 * Pins: server:tool → hash of name + description + schema (the CLI computes
 * it). A tool whose hash differs from its approved pin is a finding; a new
 * tool is not (it has nothing to differ from), it is pinned on approval.
 */
export function diffToolPins(file: string, approved: Readonly<Record<string, string>>, current: Readonly<Record<string, string>>): AiFinding[] {
  const out: AiFinding[] = []
  for (const [id, hash] of Object.entries(current)) {
    const was = approved[id]
    if (was && was !== hash) {
      const [server, ...rest] = id.split(':')
      out.push(finding('mcp_tool_changed', file, 0, id, `Tool "${clip(rest.join(':'), 40)}" of server "${clip(server, 40)}" changed since it was approved.`))
    }
  }
  return out
}

/** The text a pin hashes, so the CLI and any other caller hash the same bytes. */
export function pinText(t: McpToolInfo): string {
  return `${t.name}\n${t.description}\n${t.schema}`
}

// ── llm_calls ────────────────────────────────────────────────────────────────

const LLM_IMPORT = /\bfrom\s+['"](openai|@anthropic-ai\/sdk|@anthropic-ai\/[\w-]+|ai|@ai-sdk\/[\w-]+|@google\/genai|@google\/generative-ai|groq-sdk|@mistralai\/mistralai|cohere-ai|ollama|@langchain\/[\w-]+|langchain(\/[\w-]+)?|@openrouter\/[\w-]+|replicate|together-ai)['"]|\brequire\(\s*['"](openai|@anthropic-ai\/sdk|ai|groq-sdk|@google\/generative-ai)['"]\s*\)|^\s*(from|import)\s+(openai|anthropic|google\.generativeai|google\.genai|litellm|langchain\w*|groq|mistralai|cohere|ollama)\b/m
const LLM_HOST = /https:\/\/(api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|openrouter\.ai\/api|api\.groq\.com|api\.mistral\.ai|api\.x\.ai|api\.together\.xyz|api\.deepseek\.com)/
const LLM_CALL = /\b(chat\.completions\.create|completions\.create|responses\.create|messages\.create|messages\.stream|generateText|streamText|generateObject|streamObject|generateContent|generate_content|invoke|ChatCompletion\.create|litellm\.completion|ollama\.chat)\s*\(/
const PUBLIC_ENV_KEY = /\b(process\.env|import\.meta\.env)\.((NEXT_PUBLIC|VITE|EXPO_PUBLIC|REACT_APP|PUBLIC|NUXT_PUBLIC|GATSBY|VUE_APP)_[A-Z0-9_]*(OPENAI|ANTHROPIC|CLAUDE|GEMINI|GOOGLE_AI|GENAI|GROQ|MISTRAL|OPENROUTER|XAI|GROK|DEEPSEEK|COHERE|TOGETHER|REPLICATE|LLM|AI)[A-Z0-9_]*(KEY|TOKEN|SECRET))\b/
const BROWSER_FLAG = /\bdangerouslyAllowBrowser\s*:\s*true\b/
const USE_CLIENT = /^\s*['"]use client['"]/m
const CLIENT_PATH = /(^|\/)(src\/(components|pages|views|screens|hooks)|components|app\/.*\/(page|layout)\.(t|j)sx|pages\/(?!api\/)[^/]+\.(t|j)sx?$)/
const LLM_KEY_LITERAL = /['"`](sk-ant-[A-Za-z0-9_-]{20,}|sk-or-v1-[a-f0-9]{32,}|sk-(proj-|svcacct-)?[A-Za-z0-9_-]{32,}|AIza[0-9A-Za-z_-]{35}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,})['"`]/
const SYSTEM_SLOT = /\b(system|systemPrompt|system_prompt|instructions|systemInstruction)\s*[:=]\s*(`[^`]*\$\{|['"][^'"]*['"]\s*\+|f['"][^'"]*\{)|role\s*:\s*['"]system['"][^}]{0,120}content\s*:\s*(`[^`]*\$\{|['"][^'"]*['"]\s*\+)|SystemMessage\(\s*(`[^`]*\$\{|f['"])/
const REQUEST_VALUE = /\b(req|request|ctx|c)\.(body|query|params)\b|\b(body|query|searchParams|formData|params|input|userInput|user_input|userMessage|message|prompt|question|args)\b|request\.json\(\)|request\.form|request\.args/
const SINK = /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|document\.write\(|\beval\(|new Function\(|\bexec(Sync)?\(|\bspawn(Sync)?\(|child_process|\bsubprocess\.(run|call|Popen)|os\.system\(|\.unsafe\(|\$queryRawUnsafe|\$executeRawUnsafe|\.raw\(\s*`/
const MODEL_OUTPUT = /\b(completion|choices\[0\]|output_text|\.text\b|message\.content|content\[0\]|generated\w*|aiResponse|llmResponse|modelOutput|result\.text|response\.text|answer|reply)\b/
const TOOL_DEF = /\btools\s*:\s*[[{]|\btool\(\s*\{|\bfunctions\s*:\s*\[|@tool\b|\bdefineTool\(|\bfunction_declarations\b|\bStructuredTool\b|\bDynamicTool\b/
const TOOL_BODY = /\b(execute|handler|func|invoke|call)\s*[:=]\s*(async\s*)?(\(|function\b|[A-Za-z_$][\w$]*\s*=>)|@tool\b|\btool_use\b|\btool_calls\b|\bfunction_call\b|\bfunctionCall(s)?\b/
const TOOL_BODY_SPAN = 40
const TOOL_EXEC = /\bexec(Sync)?\(|\bspawn(Sync)?\(|\beval\(|new Function\(|\bsubprocess\.|os\.system\(|\bwriteFile(Sync)?\(|fs\.rm|\brmSync\(|shutil\.rmtree/
const SECRET_IN_PROMPT = /(content|prompt|system|instructions|messages)[^\n]{0,80}\$\{\s*(process\.env|Deno\.env\.get\(|import\.meta\.env)[.(]?['"]?[A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD)/
const MINIFIED_LINE = 1500
const OUTPUT_LIMIT = /\b(max_tokens|maxTokens|max_output_tokens|maxOutputTokens|max_completion_tokens|maxCompletionTokens|num_predict)\b/

function stripCommentsJs(lines: string[], py: boolean): string[] {
  const out: string[] = []
  let inBlock = false
  for (const raw of lines) {
    let line = raw
    if (py) {
      out.push(/^\s*#/.test(line) ? '' : line)
      continue
    }
    if (inBlock) {
      const end = line.indexOf('*/')
      if (end === -1) {
        out.push('')
        continue
      }
      line = ' '.repeat(end + 2) + line.slice(end + 2)
      inBlock = false
    }
    if (/^\s*\/\//.test(line)) {
      out.push('')
      continue
    }
    const start = line.indexOf('/*')
    if (start !== -1 && line.indexOf('*/', start + 2) === -1 && !/['"`]/.test(line.slice(0, start))) {
      inBlock = true
      line = line.slice(0, start)
    }
    out.push(line)
  }
  return out
}

/** True when the source file calls a model (an LLM SDK import or a model host URL). */
/** @public Used by the server copy and its tests. */
export function callsModel(text: string): boolean {
  return LLM_IMPORT.test(text) || LLM_HOST.test(text)
}

/** A key-shaped literal that is a test fixture: marked fake in its value or its name. */
const FIXTURE_VALUE = /fake|dummy|example|placeholder|sample|mock|redacted|not[-_]?real|for[-_]?tests?|x{6,}|0{8,}|0123456789|abcdefghij/i
const FIXTURE_NAME = /\b\w*(fake|dummy|example|mock|placeholder|sample)\w*\s*[:=]/i
function fixtureKey(line: string, key: string): boolean {
  return FIXTURE_VALUE.test(key) || FIXTURE_NAME.test(line)
}

/** A Firebase web config (apiKey beside authDomain / messagingSenderId): its Google key ships to every browser by design. */
const FIREBASE_WEB_CONFIG = /\bauthDomain\s*:\s*['"][^'"]*\.firebaseapp\.com['"]|\bmessagingSenderId\s*:/

function llmFindings(path: string, text: string): AiFinding[] {
  const out: AiFinding[] = []
  const py = /\.py$/i.test(path)
  const raw = text.split(/\r?\n/)
  // A minified bundle is build output: the CLI's bundle scan reads those for keys.
  if (raw.some((l) => l.length > MINIFIED_LINE)) return []
  const lines = stripCommentsJs(raw, py)
  const firstLine = (re: RegExp) => {
    for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) return i + 1
    return 0
  }
  // A model key literal is a finding in any source file, model call or not. A test
  // fixture is not a key, and a Firebase web config's apiKey is public by design.
  const firebaseConfig = FIREBASE_WEB_CONFIG.test(text)
  const lit = lines.findIndex((l) => {
    const k = LLM_KEY_LITERAL.exec(l)
    return Boolean(k) && !fixtureKey(l, k![1]) && !(firebaseConfig && k![1].startsWith('AIza'))
  }) + 1
  if (lit) {
    const m = LLM_KEY_LITERAL.exec(lines[lit - 1])
    const label = m ? (m[1].startsWith('sk-ant') ? 'Anthropic' : m[1].startsWith('sk-or') ? 'OpenRouter' : m[1].startsWith('AIza') ? 'Google' : m[1].startsWith('gsk_') ? 'Groq' : m[1].startsWith('xai-') ? 'xAI' : 'OpenAI') : 'model'
    out.push(finding('llm_key_in_source', path, lit, label, `${path}:${lit} has a ${label} key written in the code.`))
  }
  const publicKey = firstLine(PUBLIC_ENV_KEY)
  if (publicKey) {
    const m = PUBLIC_ENV_KEY.exec(lines[publicKey - 1])
    const name = m ? m[2] : 'a public variable'
    out.push(finding('llm_key_in_client', path, publicKey, name, `${path}:${publicKey} reads the model key from ${name}, which the build puts in the browser bundle.`))
  }
  const joined = lines.join('\n')
  if (!callsModel(joined)) return out
  const browserFlag = firstLine(BROWSER_FLAG)
  if (browserFlag) {
    out.push(finding('llm_key_in_client', path, browserFlag, 'dangerouslyAllowBrowser', `${path}:${browserFlag} turns on dangerouslyAllowBrowser, so the model key runs in the browser.`))
  } else if (!publicKey && (USE_CLIENT.test(text) || (CLIENT_PATH.test(path) && /\.(t|j)sx$/.test(path))) && LLM_IMPORT.test(joined) && !/\bfrom\s+['"]ai\/(react|rsc|svelte|vue)['"]|from\s+['"]@ai-sdk\/(react|svelte|vue)['"]/.test(joined) && LLM_CALL.test(joined)) {
    const at = firstLine(LLM_CALL)
    out.push(finding('llm_key_in_client', path, at, 'client-component', `${path}:${at} calls a model from browser code, so the key goes to the browser.`))
  }
  lines.forEach((line, i) => {
    if (SYSTEM_SLOT.test(line) && REQUEST_VALUE.test(line)) {
      out.push(finding('llm_untrusted_in_system', path, i + 1, `line-${i + 1}`, `${path}:${i + 1} builds the system prompt with text that looks like it comes from the request.`))
    }
    const sink = SINK.exec(line)
    if (sink && MODEL_OUTPUT.test(line)) {
      out.push(finding('llm_output_to_sink', path, i + 1, sink[0].replace(/[^\w$.]/g, ''), `${path}:${i + 1} passes what looks like model output to ${sink[0].replace(/[(\s=`]+$/, '')}.`))
    }
    if (SECRET_IN_PROMPT.test(line)) {
      out.push(finding('llm_secret_in_prompt', path, i + 1, `line-${i + 1}`, `${path}:${i + 1} puts a secret environment variable inside a prompt.`))
    }
  })
  if (TOOL_DEF.test(joined)) {
    // The command must run inside a tool's body or the loop that answers tool calls,
    // not anywhere in the file (a tool used only for structured output is not agency).
    let exec = 0
    for (let i = 0; i < lines.length && !exec; i++) {
      if (!TOOL_BODY.test(lines[i])) continue
      for (let j = i; j < Math.min(lines.length, i + TOOL_BODY_SPAN); j++) {
        if (TOOL_EXEC.test(lines[j])) {
          exec = j + 1
          break
        }
      }
    }
    if (exec) out.push(finding('llm_tool_exec', path, exec, 'tool-exec', `${path}:${exec} runs commands or writes files inside a tool the model can call.`))
  }
  if (LLM_CALL.test(joined) && !OUTPUT_LIMIT.test(joined)) {
    const at = firstLine(LLM_CALL)
    out.push(finding('llm_unbounded', path, at, 'no-limit', `${path}:${at} calls a model with no output token limit in this file.`))
  }
  // Same rule, same subject twice in one file: keep the first.
  const seen = new Set<string>()
  return out.filter((f) => (seen.has(f.key) ? false : (seen.add(f.key), true)))
}

// ── the scan ─────────────────────────────────────────────────────────────────

export interface AiScanResult {
  findings: AiFinding[]
  /** Files each scanner read. */
  scanned: Record<AiScanner, number>
  /** Source files that call a model. */
  modelCallFiles: number
}

/** Scan repo files (path → text). Files no scanner reads are ignored. `workflowDefault`: the repository's setting, when the caller could read it. */
export function scanAiFiles(files: readonly AiScanFile[], workflowDefault: WorkflowDefault = null): AiScanResult {
  const norm = files.map((f) => ({ path: normalizeAiPath(f.path), text: f.text }))
  const findings: AiFinding[] = []
  const scanned: Record<AiScanner, number> = { agent_rules: 0, mcp_config: 0, llm_calls: 0 }
  let modelCallFiles = 0
  const skillFiles: AiScanFile[] = []
  const launches: AutorunLaunch[] = []
  for (const f of norm) {
    const kind = aiPathKind(f.path)
    if (kind !== null && kind !== 'source') launches.push(...autorunLaunches(f.path, f.text))
    if (/(^|\/)skills\/[^/]+\//.test(f.path) && (kind === 'agent_rules' || kind === 'agent_settings' || kind === 'mcp_config')) skillFiles.push(f)
    if (kind === 'agent_rules') {
      scanned.agent_rules++
      findings.push(...agentInstructionFindings(f.path, f.text), ...oversized(f.path, f.text), ...skillAutorunFindings(f.path, f.text))
    } else if (kind === 'agent_settings') {
      scanned.agent_rules++
      findings.push(...agentSettingsFindings(f.path, f.text))
    } else if (kind === 'skill_code') {
      scanned.agent_rules++
      if (callsModel(f.text)) modelCallFiles++
      findings.push(...skillCodeFindings(f.path, f.text), ...(SOURCE_EXT.test(f.path) && !SKIP_SOURCE.test(f.path) ? llmFindings(f.path, f.text) : []))
    } else if (kind === 'workflow') {
      scanned.agent_rules++
      findings.push(...workflowFindings(f.path, f.text, workflowDefault))
    } else if (kind === 'mcp_config') {
      scanned.mcp_config++
      findings.push(...scanMcpConfig(f.path, f.text), ...hookDownloadFindings(f.path, f.text))
    } else if (kind === 'source') {
      scanned.llm_calls++
      if (callsModel(f.text)) modelCallFiles++
      findings.push(...llmFindings(f.path, f.text))
    }
  }
  findings.push(...skillFindings(skillFiles), ...autorunFindings(launches))
  const order: AiScanSeverity[] = ['high', 'medium', 'low', 'info']
  findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line)
  return { findings, scanned, modelCallFiles }
}

/** @public Used by the server copy: findings at medium or above are filed as reports; lower ones are listed only. */
export function aiSeverityFiles(s: AiScanSeverity): boolean {
  return s === 'high' || s === 'medium'
}
