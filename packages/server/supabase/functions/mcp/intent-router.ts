/**
 * FILE: packages/mcp/src/intent-router.ts
 * PURPOSE: Which use_mushi intent a sentence means. Shared by the stdio and
 *          the hosted server: functions/mcp/intent-router.ts is a
 *          byte-identical copy (use-mushi-router.test.ts pins that).
 *
 * The router used to look for the intent's key inside the text, so its own
 * example "set up Mushi" missed `setup` and answered with project status, and
 * so did "help me install Mushi" and every sentence that was not English
 * (outside audit, 2026-12-20). Rules are tried in order and the first that
 * matches wins, so a narrow meaning ("verify the fix") comes before a broad
 * one ("fix"). Dependency-free: Deno and Node both load it.
 */

/** Latin words match whole; Japanese, Chinese and Thai have no spaces, so they match anywhere. */
const words = (...list: string[]): RegExp => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${list.join('|')})(?![\\p{L}\\p{N}])`, 'u')

const FIX_DONE = words('fix', 'fixes', 'fixed', 'arreglo', 'arreglado', 'corrección')
/**
 * A question about a fix that exists: "did the login fix work", "is it fixed",
 * "check that the fix worked". Here "fix" is a thing or "fixed"; in "fix login,
 * it is broken" it is the request, and a check word elsewhere changes nothing.
 * The gaps are short and stop at a comma, so a long text costs nothing.
 */
const THE_FIX = '(?:the|this|that|my|our|your|last|latest)(?: [\\p{L}\\p{N}]+){0,2} fix(?:es)?|fixed|(?:el|la|este|esta) (?:arreglo|corrección)|arreglad[oa]|corregid[oa]'
const FIX_CHECKED = [
  words(`(?:verify|verifies|confirm|check|test|did|does|do|has|have|is|was|are|were|see if|verificar?|comprueba|comprobar|confirmar?|funcionó|funciona|está)(?: [^,.;]{0,40})? (?:${THE_FIX})`),
  words(`(?:${THE_FIX})(?: [^,.;]{0,20})? (?:works?|worked|working|holds?|held|live|landed|funcionó|funciona)`),
] as const
const FIX_VERB = words('fix', 'debug', 'arregla', 'arreglar')
const BUG = words('bugs?', 'crash(?:es|ed)?', 'errors?', 'broken', 'errores', 'fallos?', 'roto')

type Rule = readonly [key: string, matches: (text: string) => boolean]

const any = (...patterns: RegExp[]) => (text: string): boolean => patterns.some((p) => p.test(text))

const RULES: readonly Rule[] = [
  // "verify the fix", "did the fix work", 「直ったか確認」. Not "fix the bug".
  ['verify', any(
    ...FIX_CHECKED,
    words('verify', 'verification', 'regressions?', 'still broken', 'came back', 'verificar', 'verificación'),
    /直った|直っている|修正.*確認|修复.*(?:验证|确认)|(?:验证|确认).*修复|ตรวจ.*แก้|แก้.*(?:หรือยัง|แล้วไหม)/u,
  )],
  // "fix the bug on the install page" is about the bug.
  ['fix', (t) => FIX_VERB.test(t) && BUG.test(t)],
  ['setup', any(
    words('set(?:ting)? ?-?up', 'install(?:s|ed|ing|ation)?', 'get(?:ting)? started', 'onboard(?:ing)?', 'connect(?:ed|ing|ion)?', 'configur(?:e|ed|ing|ation)', 'integrate', 'add mushi', 'api keys?', 'sdk', 'instalar?', 'instalación', 'configurar?', 'configuración', 'conectar?'),
    /セットアップ|設定|導入|インストール|接続|安装|設置|设置|配置|接入|ติดตั้ง|ตั้งค่า|เชื่อมต่อ/u,
  )],
  ['qa', any(words('qa', 'tests?', 'testing', 'stor(?:y|ies)', 'playwright', 'coverage', 'pruebas?'), /テスト|测试|測試|ทดสอบ/u)],
  ['pipeline', any(words('pipelines?', 'skills?', 'workflows?'), /パイプライン|スキル|流水线|技能|ไปป์ไลน์|สกิล/u)],
  ['design', any(words('design', 'tokens?', 'colou?rs?', 'fonts?', 'spacing', 'diseño', 'colores'), /デザイン|配色|设计|設計|颜色|ดีไซน์|ออกแบบ/u)],
  ['audit', any(words('audits?', 'scorecard', 'security review', 'auditor[ií]a', 'auditar'), /監査|審査|审计|审核|ตรวจสอบระบบ/u)],
  ['fix', any(
    FIX_DONE, BUG,
    words('debug', 'repair', 'solve', 'resolve', 'diagnos(?:e|is)', 'triage', 'root cause', 'arregla', 'arreglar', 'corrige', 'corregir', 'diagnóstico', 'diagnosticar'),
    /バグ|不具合|直し|直す|修正|エラー|診断|原因|修复|修復|错误|故障|诊断|แก้|บั๊ก|ข้อผิดพลาด|วินิจฉัย/u,
  )],
]

/**
 * The use_mushi intent `text` asks for; `status` when it names none, which is
 * the general orientation. `known` limits the answer to intents the server has.
 */
export function matchMushiIntent(text: string, known: (key: string) => boolean = () => true): string {
  const t = text.slice(0, 500).normalize('NFKC').toLowerCase().replace(/[\s_]+/g, ' ').trim()
  // An exact key always means itself ("status", "qa").
  if (t !== '' && known(t) && (t === 'status' || RULES.some(([key]) => key === t))) return t
  return RULES.find(([key, matches]) => known(key) && matches(t))?.[0] ?? 'status'
}
