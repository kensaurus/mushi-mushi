/**
 * CI reporter for the public Actions log. The suite runs against the live
 * console, and Playwright's own reporters print what an element held
 * ("Received: <a real bug title>") and the call log. This one prints each
 * test's result and only the spec-written part of a failure: the matcher,
 * the locator and the expected value, never what the page showed.
 */
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter'

const STOP = /^\s*(Received|Call log|Actual|-\s+Expected|\+\s+Received)\b/

function specSide(message: string): string {
  const out: string[] = []
  for (const raw of message.replace(/\u001b\[[0-9;]*m/g, '').split('\n')) {
    if (STOP.test(raw)) break
    if (raw.trim()) out.push(`      ${raw.trim().slice(0, 200)}`)
    if (out.length >= 4) break
  }
  return out.join('\n')
}

class CiReporter implements Reporter {
  private counts = { passed: 0, failed: 0, skipped: 0, flaky: 0 }

  onTestEnd(test: TestCase, result: TestResult) {
    const outcome = test.outcome()
    const title = test.titlePath().slice(1).join(' › ')
    if (outcome === 'skipped') {
      this.counts.skipped++
      const why = test.annotations.find((a) => a.type === 'skip')?.description ?? ''
      console.log(`  -  ${title}${why ? `  (${why.slice(0, 120)})` : ''}`)
      return
    }
    if (outcome === 'expected') {
      this.counts.passed++
      console.log(`  ✓  ${title} (${Math.round(result.duration / 100) / 10}s)`)
      return
    }
    if (outcome === 'flaky') {
      this.counts.flaky++
      console.log(`  ~  ${title} (flaky)`)
      return
    }
    if (result.status === 'passed') return
    if (result.retry < test.retries) return
    this.counts.failed++
    console.log(`  ✘  ${title}`)
    const err = result.errors[0]?.message
    if (err) console.log(specSide(err))
  }

  onEnd(result: FullResult) {
    const c = this.counts
    console.log(`\n${c.passed} passed, ${c.failed} failed, ${c.flaky} flaky, ${c.skipped} skipped (${result.status})`)
  }
}

export default CiReporter
