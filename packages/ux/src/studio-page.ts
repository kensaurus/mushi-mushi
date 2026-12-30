// SPDX-License-Identifier: MIT
/**
 * The studio's single page (served by dashboard.ts). Plain HTML + a small
 * script: no build step, no network beyond its own 127.0.0.1 server.
 *
 * Launcher: what it does, what it uses, and three filled-in fields (agent,
 * start command, screens) with one Start button. Everything else sits under
 * "More choices".
 * Run view: what is happening now, each screen as a picture before and after
 * with the measured difference in words, and what to do next when it stops.
 *
 * String.raw: backslashes in the page are written once, as in any script.
 * The part between "pure:start" and "pure:end" uses no page and no network;
 * studio-page.test.ts runs it on its own.
 */

export const STUDIO_PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mushi Mushi UX studio</title>
<style>
/* Values copied from the console (apps/admin/src/styles): ink on light panels, one pine bar, ink button. */
:root{color-scheme:light;--bg:oklch(0.972 0.005 258);--panel:#fff;--soft:oklch(0.94 0.008 255);--fg:oklch(0.14 0.010 260);--muted:oklch(0.39 0.026 259);--line:oklch(0.80 0.014 255);--edge:oklch(0.62 0.014 255);
--accent:oklch(0.24 0.02 262);--accentfg:oklch(0.99 0 0);--focus:oklch(0.48 0.17 240);--pine:#123b30;--onpine:#fff;--onpinesoft:#cfe3d8;--pinerule:#5a9a83;
--ok:oklch(0.42 0.17 155);--okbg:oklch(0.955 0.03 155);--warn:oklch(0.42 0.14 80);--warnbg:oklch(0.965 0.035 80);--bad:oklch(0.45 0.20 25);--badbg:oklch(0.958 0.028 25);--info:oklch(0.42 0.16 240);--infobg:oklch(0.955 0.025 240);--idle:oklch(0.39 0.026 259);--idlebg:oklch(0.94 0.008 255)}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--bg:oklch(0.155 0.005 285);--panel:oklch(0.215 0.007 285);--soft:oklch(0.255 0.007 285);--fg:oklch(0.93 0.005 285);--muted:oklch(0.80 0.005 285);--line:oklch(0.38 0.005 285);--edge:oklch(0.56 0.005 285);
--accent:oklch(0.93 0.006 285);--accentfg:oklch(0.17 0.01 285);--focus:oklch(0.78 0.12 240);--pine:#0c241d;--onpine:#f4f8f5;--onpinesoft:#c3d9ce;--pinerule:#4c8570;
--ok:oklch(0.84 0.14 155);--okbg:oklch(0.29 0.05 155);--warn:oklch(0.84 0.12 75);--warnbg:oklch(0.30 0.05 75);--bad:oklch(0.82 0.11 25);--badbg:oklch(0.30 0.07 25);--info:oklch(0.83 0.09 240);--infobg:oklch(0.29 0.05 240);--idle:oklch(0.80 0.005 285);--idlebg:oklch(0.29 0.008 285)}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--fg)}
button,select,input,textarea{font:inherit;color:inherit}code{font-family:ui-monospace,Consolas,monospace;font-size:.92em}a{color:var(--info)}
:focus-visible{outline:3px solid var(--focus)!important;outline-offset:2px}
header{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;padding:8px 20px;background:var(--pine);color:var(--onpine);min-height:56px}
h1{font-size:16px;margin:0;display:flex;gap:9px;align-items:center}h1 small{color:var(--onpinesoft);font-weight:400;font-size:14px;overflow-wrap:anywhere}
header select{background:var(--pine);color:var(--onpine);border-color:var(--pinerule);max-width:340px;min-width:0}header .btn{background:transparent;color:var(--onpine);border-color:var(--pinerule)}
.grow{flex:1}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--edge);background:var(--panel);border-radius:8px;padding:6px 14px;min-height:40px;cursor:pointer;font-weight:600;text-decoration:none;color:inherit;white-space:nowrap}
.btn:hover{background:var(--soft)}header .btn:hover{background:var(--pinerule)}
.btn.primary{background:var(--accent);color:var(--accentfg);border-color:var(--accent)}.btn.primary:hover{opacity:.88}.btn.big{min-height:52px;font-size:17px;padding:10px 28px}.btn.plain{border-color:transparent;background:transparent;text-decoration:underline;font-weight:400}
.btn:disabled{opacity:.55;cursor:not-allowed}
select,input[type=text],input[type=number],textarea{border:1px solid var(--edge);background:var(--panel);border-radius:8px;padding:7px 10px;min-width:0;min-height:40px;width:100%}header select{width:auto}
input[type=checkbox],input[type=radio]{width:18px;height:18px;margin:0;accent-color:var(--accent);flex:none}
.status{padding:14px 20px;border-bottom:1px solid var(--line);background:var(--panel);display:grid;gap:10px}
.status .top{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}.status h2{margin:0;font-size:20px;line-height:1.25}.status p{margin:0;max-width:90ch;color:var(--muted);overflow-wrap:anywhere}
.mid{display:flex;flex-wrap:wrap;gap:10px 24px;align-items:center;justify-content:space-between}.mid>div:first-child{flex:1 1 420px;min-width:0;display:grid;gap:10px;justify-items:start}.actions{display:flex;flex-wrap:wrap;gap:8px}
.meter{height:10px;background:var(--idlebg);border-radius:5px;overflow:hidden;display:flex;gap:2px}.meter i{display:block;height:100%}
.chip{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:999px;font-size:13px;font-weight:600;white-space:nowrap}
.s-accepted,.p-done{background:var(--okbg);color:var(--ok)}.s-reverted,.p-failed{background:var(--badbg);color:var(--bad)}.s-regressed,.s-interrupted,.p-stopped{background:var(--warnbg);color:var(--warn)}
.s-iterating,.s-baseline,.p-live{background:var(--infobg);color:var(--info)}.s-pending,.s-skipped,.s-blocked{background:var(--idlebg);color:var(--idle)}
.dot{width:9px;height:9px;border-radius:50%;background:currentColor;display:inline-block;flex:none}
.sub{color:var(--muted);font-size:14px}.mono{font-family:ui-monospace,Consolas,monospace;font-size:13px;overflow-wrap:anywhere}
main{display:grid;grid-template-columns:minmax(250px,320px) minmax(0,1fr);align-items:start}
main.solo{grid-template-columns:minmax(0,1fr)}main.solo nav{display:none}
nav{border-right:1px solid var(--line);min-height:60vh;align-self:stretch}
nav button{all:unset;box-sizing:border-box;display:flex;gap:10px;align-items:center;width:100%;padding:10px 14px;border-bottom:1px solid var(--line);cursor:pointer}nav button>span:last-child{min-width:0;flex:1;display:grid;gap:3px;justify-items:start}
nav button:focus-visible,.att:focus-visible{outline-offset:-3px!important}
nav button:hover{background:var(--soft)}nav button[aria-current=true]{background:var(--panel);box-shadow:inset 4px 0 0 var(--accent)}
nav img,nav .noimg{width:44px;height:58px;object-fit:cover;object-position:top;border:1px solid var(--line);border-radius:5px;background:var(--idlebg);flex:none}
.row{display:flex;justify-content:space-between;gap:10px;align-items:center;min-width:0}.row .chip{flex-shrink:0}.label{font-weight:600;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
section.detail{padding:18px 22px 28px;min-width:0}section.detail h2{margin:0;font-size:20px}
.lead{margin:4px 0 0;max-width:90ch;overflow-wrap:anywhere}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:12px 0}
.seg{display:inline-flex;border:1px solid var(--edge);border-radius:8px;background:var(--panel)}.seg button{all:unset;box-sizing:border-box;padding:7px 13px;min-height:38px;cursor:pointer;font-size:14px;border-radius:6px}
.seg button[aria-pressed=true]{background:var(--accent);color:var(--accentfg)}
.split{display:grid;gap:22px;align-items:start}.split>*{min-width:0}
@media (min-width:1180px){.split.mobile{grid-template-columns:minmax(0,560px) minmax(0,1fr)}.split.mobile .side>:first-child{margin-top:0}}
.compare{position:relative;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--panel)}.mobile .compare{max-width:420px}
.compare img{display:block;width:100%;height:auto}.compare .after{position:absolute;inset:0;clip-path:inset(0 0 0 var(--cut,50%))}
.compare .diff{position:absolute;inset:0;mix-blend-mode:multiply;opacity:.85}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}.pair figure,.one figure{margin:0;min-width:0}.one{max-width:320px}.desktop .one{max-width:none}
figcaption{font-size:14px;font-weight:600;margin-bottom:5px}figure.better figcaption{color:var(--ok)}figure.worse figcaption{color:var(--bad)}
.pair img,.one img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:8px;background:var(--panel)}figure.better img{border:2px solid var(--ok)}figure.worse img{border:2px solid var(--bad)}
.crop{border:1px solid var(--line);border-radius:8px;background-repeat:no-repeat;background-color:var(--panel);width:100%}
.changes{display:grid;gap:14px}.changes h4{margin:0 0 4px;font-size:14px;font-weight:600}
input[type=range]{width:100%;max-width:420px;min-height:32px;accent-color:var(--accent)}
.diffs{list-style:none;margin:0;padding:0;display:grid;gap:6px}.diffs li{display:flex;gap:9px;align-items:flex-start}.diffs .g{flex:none;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-size:13px;font-weight:700}
.good .g{background:var(--okbg);color:var(--ok)}.worse .g{background:var(--badbg);color:var(--bad)}.same .g{background:var(--idlebg);color:var(--idle)}
.plan{list-style:none;margin:0;padding:0;display:grid}.plan li{display:flex;gap:9px;padding:7px 0;border-bottom:1px solid var(--line)}.plan .mark{width:18px;flex:none;text-align:center;font-weight:700}.pl-done .mark{color:var(--ok)}.pl-failed .mark{color:var(--bad)}.pl-now{color:var(--info);font-weight:600}
.attempts{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
.att{all:unset;box-sizing:border-box;cursor:pointer;border:1px solid var(--line);border-radius:10px;background:var(--panel);overflow:hidden;display:flex;flex-direction:column}
.att[aria-pressed=true]{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}.att[disabled],div.att{cursor:default}
.att img{width:100%;height:110px;object-fit:cover;object-position:top;background:var(--idlebg);display:block;border-bottom:1px solid var(--line)}
.att .body{padding:9px 11px;display:grid;gap:5px;font-size:14px;overflow-wrap:anywhere}.att .why{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:5;overflow:hidden}.now{border:2px solid var(--info);border-radius:10px;background:var(--panel);padding:11px 14px;display:grid;gap:5px;margin:0 0 14px}
pre{white-space:pre-wrap;word-break:break-word;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px;max-height:260px;overflow:auto;font-size:13px;margin:0}
h3{font-size:15px;margin:20px 0 8px}
.empty{color:var(--muted);padding:18px 0}
.setup{list-style:none;margin:8px 0 0;padding:0;max-width:720px}.setup li{display:grid;grid-template-columns:30px 1fr auto;gap:10px;align-items:center;padding:11px 4px;border-bottom:1px solid var(--line)}.setup .g{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:var(--idlebg);color:var(--idle);font-weight:700;font-size:14px}
.setup .past .g{background:var(--okbg);color:var(--ok)}.setup .here{font-weight:600}.setup .here .g{background:var(--info);color:var(--panel)}.setup .broke .g{background:var(--badbg);color:var(--bad)}.setup small{display:block;font-weight:400;color:var(--muted);font-size:13.5px;overflow-wrap:anywhere}
.next{border:1px solid var(--line);border-left:5px solid var(--warn);border-radius:10px;background:var(--panel);padding:16px 18px;display:grid;gap:10px;max-width:820px;justify-items:start}.next.bad{border-left-color:var(--bad)}.next h2,.next p{margin:0}.next>*{max-width:100%}
.cmd{display:flex;gap:8px;align-items:stretch;max-width:100%}.cmd code{background:var(--soft);border-radius:8px;padding:9px 12px;overflow-wrap:anywhere}
.form{max-width:1120px;margin:0 auto;padding:26px 20px 40px;display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:20px 36px;align-items:start}
.intro h2{font-size:29px;line-height:1.15;margin:0 0 6px;letter-spacing:-.01em}.intro>p{margin:0 0 14px;font-size:16px;color:var(--muted)}
.story{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:0 0 18px;padding:0;list-style:none}.story li{font-size:14px;line-height:1.35}.story svg{display:block;width:100%;height:auto;margin-bottom:6px}
.facts{list-style:none;margin:0;padding:0;display:grid;gap:12px}.facts li{display:grid;grid-template-columns:28px 1fr;gap:10px}.facts svg{width:26px;height:26px;color:var(--ok)}.facts b{display:block}.facts span{color:var(--muted)}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px 20px;display:grid;gap:16px}
.card h2{font-size:18px;margin:0}.card p{margin:0}[aria-invalid=true]{border-color:var(--bad);box-shadow:0 0 0 1px var(--bad)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;align-items:end}
label.f,.f{display:grid;gap:5px;font-size:14px;min-width:0}.f>span:first-child,.f>b{font-weight:600}
.grid.three{grid-template-columns:repeat(auto-fit,minmax(130px,1fr))}.check{display:flex;gap:9px;align-items:flex-start;font-size:14px}
.choice{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.choice label{display:flex;gap:9px;align-items:center;border:1px solid var(--edge);border-radius:8px;padding:9px 11px;cursor:pointer;min-height:44px}.choice label:has(input:checked){border-color:var(--accent);box-shadow:0 0 0 1px var(--accent);font-weight:600}
.pills{display:flex;flex-wrap:wrap;gap:6px}.pill{all:unset;box-sizing:border-box;cursor:pointer;border:1px solid var(--edge);border-radius:999px;padding:4px 11px;min-height:30px;font-size:14px}
.pill[aria-pressed=true]{background:var(--accent);color:var(--accentfg);border-color:var(--accent)}
.note{font-size:14px;color:var(--muted);overflow-wrap:anywhere}.warn,.status p.warn{color:var(--warn)}.err{color:var(--bad);font-weight:600}.err:empty,.note:empty,.pills:empty,.params:empty{display:none}
.params{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.problem{border:1px solid var(--warn);background:var(--warnbg);border-radius:10px;padding:13px 15px;display:grid;gap:9px;justify-items:start}.problem h3,.problem p{margin:0}
.uses{border-top:1px solid var(--line);padding-top:13px;display:grid;gap:5px;font-size:14.5px}
.go{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center}
details.more{border-top:1px solid var(--line);padding-top:4px}details.more>summary,details.log>summary,details.steps>summary{cursor:pointer;padding:9px 0;font-weight:600;font-size:14.5px}details.more>div{display:grid;gap:14px;padding:4px 0}details.more h3{margin:8px 0 -4px}
details.log{border-top:1px solid var(--line);background:var(--panel);padding:0 20px}details.log pre{margin-bottom:16px}
#lost{background:var(--badbg);color:var(--bad);padding:11px 20px;font-weight:600}
[hidden]{display:none!important}
@media (max-width:860px){
main{grid-template-columns:minmax(0,1fr)}nav{min-height:0;max-height:none;border-right:0;border-bottom:1px solid var(--line);display:flex;overflow-x:auto}nav button{flex:0 0 230px;width:230px;border-bottom:0;border-right:1px solid var(--line)}nav button[aria-current=true]{box-shadow:inset 0 -4px 0 var(--accent)}
.form{grid-template-columns:minmax(0,1fr);padding:16px 14px 104px}.intro h2{font-size:24px}.intro>p{margin-bottom:10px}.story{margin-bottom:12px}.story li{font-size:13px}
.go{position:fixed;left:0;right:0;bottom:0;background:var(--panel);border-top:1px solid var(--line);padding:10px 14px;z-index:2}.go .btn.big{flex:1}.go .err:empty{display:none}.go .err{flex-basis:100%;order:-1}
header{padding:8px 14px}header select{flex:1 1 150px;max-width:none}header .grow{display:none}.status{padding:12px 14px}section.detail{padding:14px}.actions{width:100%}.actions .btn{flex:1}}
@media (max-width:620px){.desktop .pair{grid-template-columns:minmax(0,1fr)}}
@media (max-width:460px){.choice{grid-template-columns:1fr}}
</style></head><body>
<header>
  <h1><svg width="28" height="28" viewBox="0 0 100 100" aria-hidden="true"><g transform="rotate(-3 50 50)"><rect x="8" y="8" width="84" height="84" rx="12" fill="#E03C2C"/><text x="50" y="74" text-anchor="middle" fill="#F8F4ED" font-family="'Hiragino Mincho ProN','Yu Mincho','Noto Serif CJK JP',serif" font-weight="700" font-size="60">&#x866B;</text></g></svg><span>Mushi Mushi UX studio</span> <small id="repo"></small></h1>
  <div class="grow"></div>
  <select id="runPick" aria-label="Earlier runs" hidden></select>
  <button class="btn" id="newBtn" type="button" hidden>New run</button>
</header>
<div id="lost" role="alert" hidden></div>
<div class="status" id="status" hidden>
  <div class="top"><span id="phase" class="chip"></span><h2 id="headline"></h2><span class="grow"></span><span id="clock" class="sub"></span></div>
  <div class="mid"><div><p id="phaseDetail" role="status"></p><div class="cmd" id="nextCmd" hidden></div><div class="err" id="pressError" role="alert"></div><p class="warn" id="syncProblem" role="status" hidden></p></div>
  <div class="actions"><button class="btn" id="stopBtn" type="button" hidden>■ Stop</button><button class="btn primary" id="resumeBtn" type="button" hidden>▶ Resume</button><button class="btn primary" id="changeBtn" type="button" hidden>Change and start again</button><button class="btn primary" id="prBtn" type="button" hidden>Open draft pull request</button><a class="btn primary" id="prLink" hidden target="_blank" rel="noopener"></a><a class="btn" id="consoleLink" hidden target="_blank" rel="noopener" title="The run, its screens and the merge button in the Mushi Mushi console">Review in console ↗</a></div></div>
  <div class="meter" id="meter" role="img"></div>
  <div class="sub" id="who"></div>
</div>
<div id="launcher" hidden></div>
<main id="runview" hidden><nav id="list" aria-label="Screens"></nav><section class="detail" id="detail"></section></main>
<details class="log" id="logbox" hidden><summary>Everything the run printed</summary><pre id="runlog" tabindex="0" aria-label="Run log"></pre></details>
<script>
/* pure:start */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
/** Text with its backticked commands shown as code. */
const rich = (s) => esc(s).replace(/\x60([^\x60]+)\x60/g, '<code>$1</code>')
const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60); return s < 60 ? s + ' s' : m < 60 ? m + ' min' + (m < 10 && s % 60 ? ' ' + (s % 60) + ' s' : '') : Math.floor(m / 60) + ' h ' + (m % 60) + ' min' }
const many = (n, one, more) => n + ' ' + (n === 1 ? one : more || one + 's')
/** A phase line as a sentence: "step 3 of 4" -> "Step 3 of 4." */
const sentence = (s) => { const t = String(s || 'Taking the first pictures').trim(); return t[0].toUpperCase() + t.slice(1) + (/[.…]$/.test(t) ? '' : '.') }
const lastOf = (list) => list[list.length - 1]

/** The accessibility rules a new app breaks most, in plain words; any other keeps its own text. */
const RULES = { 'color-contrast': 'Text too faint against its background', label: 'Fields without a name', 'button-name': 'Buttons without a name', 'link-name': 'Links without a name', 'image-alt': 'Pictures without a description', 'select-name': 'Lists without a name' }
/** Everything one capture measured, as name -> count, in words a person can read. */
function problemsOf(probes) {
  const out = new Map(), p = probes || {}
  for (const a of p.axe || []) out.set(RULES[a.id] || a.help, a.count)
  if (p.smallTargets) out.set('Buttons or links too small to tap (under 24 px)', p.smallTargets)
  if (p.overflowX) out.set('The page scrolls sideways', 1)
  if ((p.layout || []).length) out.set('Parts that overlap or stick out', p.layout.length)
  if ((p.consoleErrors || []).length) out.set('Errors in the browser console', p.consoleErrors.length)
  if (p.cls > 0.1) out.set('The page jumps while it loads', 1)
  return out
}
/** The measured difference between two captures: fixed or fewer first, then worse, then still there. */
function differences(before, after) {
  const b = problemsOf(before), a = problemsOf(after), good = [], worse = [], same = []
  for (const [name, n] of b) {
    const now = a.get(name) || 0
    if (now < n) good.push({ tone: 'good', text: name + ': ' + (now ? n + ' → ' + now : (n > 1 ? n + ' → 0' : 'fixed')) })
    else if (now === n) same.push({ tone: 'same', text: name + ': still ' + (n > 1 ? n : 'there') })
  }
  for (const [name, now] of a) { const n = b.get(name) || 0; if (now > n) worse.push({ tone: 'worse', text: name + ': ' + (n ? n + ' → ' + now : now > 1 ? now + ' new' : 'new') }) }
  return [...worse, ...good, ...same]
}
/** The step's own share of the screen that looks different, in words. */
const share = (ratio) => ratio == null ? '' : ratio < 0.0005 ? 'Nothing visible changed.' : ratio < 0.01 ? 'Less than 1% of the screen looks different.' : Math.round(ratio * 100) + '% of the screen looks different.'

/** The screenshot attempt n started from: the last kept attempt before it, else the first picture. */
function startedFrom(s, n, v) {
  const kept = lastOf(s.iterations.filter((i) => i.n < n && i.outcome === 'accepted' && i.after[v]))
  return (kept && kept.after[v]) || s.baseline[v] || null
}
/** Why a kept change still wants a person: the run says it in the attempt's reason. */
function reviewWords(plain) {
  if (/nothing visible/i.test(plain)) return 'Nothing visible changed: read the code before you merge.'
  const gone = /: (.* gone \(.*\))\. Problem score/.exec(plain)
  return gone ? gone[1][0].toUpperCase() + gone[1].slice(1) + '. Check that this is right before you merge.' : 'Look at this change before you merge.'
}
/** Why one attempt ended as it did, in words: what got worse on which screen size, never a score. */
function attemptWords(s, i) {
  const plain = String(i.reason || '').replace(/^Step \d+\/\d+: /, '')
  if (i.outcome === 'accepted') return i.needsReview ? reviewWords(plain) : share(Math.max(0, ...Object.values(i.pixelDiff || {})))
  if (i.checker && i.checker.verdict === 'revert') return 'The second look preferred the version before. ' + (i.checker.summary || '')
  if (i.outcome === 'rejected') {
    const worse = [], http = /now answers HTTP (\d+)/.exec(plain)
    if (http) worse.push('The page shows an error (HTTP ' + http[1] + ')')
    if (/most of the page is gone/.test(plain)) worse.push('Most of the page is gone')
    for (const [v, where] of [['mobile', 'phone'], ['desktop', 'desktop']]) {
      const b = startedFrom(s, i.n, v)
      if (b && i.after[v]) for (const d of differences(b.probes, i.after[v].probes)) if (d.tone === 'worse') worse.push(d.text + ' (' + where + ')')
    }
    if (worse.length) return 'Got worse: ' + worse.join('; ') + '.'
  }
  return plain.replace(/^Rolled back: /, 'Got worse: ').replace(/\bmobile: /g, 'phone: ').replace(/ \(problem score [^)]*\)/g, '')
}
/**
 * Which two pictures a screen shows. Without a pick: what the person gets, so the first
 * picture against the last KEPT one, never against an attempt that was taken back.
 */
function picturesOf(s, v, pick) {
  const at = pick == null ? null : s.iterations.find((i) => i.n === pick)
  if (at) return { kind: at.outcome === 'accepted' ? 'kept' : 'back', before: startedFrom(s, at.n, v), after: at.after[v] || null, attempt: at, step: true }
  if (s.status === 'regressed') return { kind: 'moved', vp: 'desktop', before: ((lastOf(s.iterations.filter((i) => i.outcome === 'accepted' && i.after.desktop)) || { after: {} }).after.desktop) || s.baseline.desktop || null, after: { png: 'shots/' + s.surface.key + '/regressed-desktop.png', probes: null } }
  const kept = lastOf(s.iterations.filter((i) => i.outcome === 'accepted' && i.after[v]))
  if (kept) return { kind: 'kept', before: s.baseline[v] || null, after: kept.after[v], attempt: kept }
  const tried = lastOf(s.iterations.filter((i) => i.after[v]))
  if (tried) return { kind: 'back', before: startedFrom(s, tried.n, v), after: tried.after[v], attempt: tried, step: true }
  return { kind: 'before', before: s.baseline[v] || null, after: null }
}
/** What stopped a run, in plain words, and the one thing to do next: resume, change (the settings) or new. */
function stopAdvice(state, interrupted) {
  const err = String(state.error || ''), cmd = (state.options && state.options.devCommand) || '', LOGIN = { 'claude-code': 'claude auth login', cursor: 'agent login', codex: 'codex login' }
  const some = state.surfaces.length > 0
  if (state.stopped) return { tone: 'stopped', title: 'You stopped this run', text: some ? 'Every change kept so far is safe on its branch. Resume carries on with the first unfinished screen.' : 'Nothing was changed yet. Resume carries on where it stopped.', action: 'resume' }
  if (interrupted) return { tone: 'stopped', title: 'This run was cut off', text: 'The program that ran it was closed, or the computer slept. Every change kept so far is safe on its branch. Resume carries on with the first unfinished screen.', action: 'resume' }
  // Only the agent's own errors: an app can print "unauthorized" or "quota" too.
  const agentSaid = /^Agent check failed|^\S+ stopped on "/.test(err)
  if (agentSaid && /not (signed|logged) in|please (log|sign) ?in|unauthori[sz]ed/i.test(err)) return { tone: 'bad', title: 'Your coding agent is not signed in', text: 'Sign in once in a terminal, then press Resume.', command: LOGIN[state.agent], action: 'resume' }
  if (agentSaid && /no usage left|(usage|session|weekly|rate).?limit|limit reached|credit balance|out of (credit|usage)|quota|insufficient/i.test(err)) return { tone: 'bad', title: 'Your coding agent’s plan has no usage left', text: 'Everything kept so far is safe. Resume when the plan has usage again.', action: 'resume' }
  if (agentSaid && /is not installed|ENOENT/.test(err)) return { tone: 'bad', title: 'Your coding agent is not installed', text: 'Install it as the message below says, start the studio again from a new terminal, then press Resume.', action: 'resume' }
  if (/^Agent check failed/i.test(err)) return { tone: 'bad', title: 'Your coding agent did not answer', text: 'Run it once by hand in this project to see what it needs, then press Resume. What it said is below.', action: 'resume' }
  if (/not in a git repository|^git is not installed|has no commit yet|no branch or commit called/i.test(err)) return { tone: 'bad', title: 'Your project is not ready for a run', text: 'A run needs git and a commit to start from. Do what the message below says, then press Resume.', action: 'resume' }
  if (/no longer holds its last kept commit/i.test(err)) return { tone: 'bad', title: 'The branch of this run was changed', text: 'Somebody or something else changed it, so this run cannot carry on. Start a new one.', action: 'change' }
  if (/install (failed|did not finish)/i.test(err)) return { tone: 'bad', title: 'Your app’s packages did not install', text: 'The copy of your project could not install its packages. Fix what the message below says, commit the fix, then start again: the copy is made from your last commit.', action: 'change' }
  if (/no screen to work on/i.test(err) || (state.phase === 'done' && !some)) return { tone: 'bad', title: 'No page was found in your app', text: 'Your app started, but no page could be opened. Check that the command below shows your app in a browser, or name the pages yourself.', command: cmd, action: 'change' }
  if (/dev server|did not answer|EADDRINUSE|HTTP 5\d\d/i.test(err)) return { tone: 'bad', title: 'Your app did not start', text: 'This command was run in a copy of your project and no page came up. Try it in a terminal (with a number such as 3100 for {port}), then correct it here.', command: cmd, action: 'change' }
  if (/worktree .* is gone/i.test(err)) return { tone: 'bad', title: 'The copy this run worked in was deleted', text: 'It cannot carry on. What was already kept is still on its branch' + (state.branch ? ' ' + state.branch : '') + '.', action: 'change' }
  return { tone: 'bad', title: 'The run stopped with an error', text: some ? 'Every change kept so far is safe on its branch. Press Resume to try again from the first unfinished screen.' : 'Read the message below, then press Resume to try again.', action: 'resume' }
}
/** The advice for a view without a Resume button: the same sentences, without the button's name. */
function withoutResume(text) { return text.replace(/,? then press Resume[^.]*\./, '.').replace(/ ?(Press )?Resume[^.]*\./, '').trim() }
/** A finished screen a person should look at: moved by another change, or with a kept change marked for review. */
function wantsEyes(s) { return s.status === 'regressed' || (s.status === 'accepted' && s.iterations.some((i) => i.outcome === 'accepted' && i.needsReview)) }
/** The finished run in one line. */
function doneWords(state) {
  const n = state.surfaces.length, kept = state.surfaces.filter((s) => s.iterations.some((i) => i.outcome === 'accepted')).length
  const check = state.surfaces.filter(wantsEyes).length
  const open = state.surfaces.filter((s) => s.status === 'blocked').length
  if (!kept && open) return { title: 'Finished: nothing was changed', text: many(open, 'screen was', 'screens were') + ' not finished: open ' + (open === 1 ? 'it' : 'one') + ' below to see why. Your app is as it was.' }
  if (!kept) return { title: 'Finished: nothing was changed', text: 'Every attempt made something worse or changed nothing, so none was kept. Your app is as it was.' }
  return { title: 'Finished: changes kept on ' + kept + ' of ' + many(n, 'screen'), text: 'The kept changes wait on their own branch; your files are as they were. Look through the screens, then open a pull request.' + (check ? ' ' + many(check, 'screen needs', 'screens need') + ' your eyes first.' : '') }
}
/** What a run may use at most: attempts, minutes, and who pays. */
function costOf(v) {
  const tries = v.screens * v.tries, worst = tries * (v.minutes + 3) + (v.steps ? v.screens * (Math.min(v.minutes, 6) + 3) : 0)
  return { tries, worst, money: v.checker ? [tries * 0.2, tries * 0.5] : null }
}
/** Whose usage the agent spends. */
function payer(agent) {
  const NAME = { 'claude-code': 'Claude', cursor: 'Cursor', codex: 'ChatGPT', 'cursor-cloud': 'Cursor' }
  if (!agent) return 'your coding agent’s own plan'
  return agent.key ? 'the API key in this terminal (' + agent.key + '), billed per use' : 'your own ' + (NAME[agent.name] || agent.label) + ' plan'
}
/** The checker's option value to select: the saved choice, "none" included, before the default. */
function checkerWanted(last, claude) {
  if (last && 'checkerModel' in last) return last.checkerModel ? (last.checkerVia || 'claude-code') + '|' + last.checkerModel : ''
  return claude ? 'claude-code|claude-opus-5-5' : ''
}
/** The form's values for a redraw. What could not be offered yet (signed out) is no choice: the saved one or the default stays. */
function keptForm(v, saved, seen) {
  const out = Object.assign({}, v), old = saved || {}
  const back = (k, known) => { if (known) out[k] = old[k]; else delete out[k] }
  if (!v.checkerModel && !seen.checker) for (const k of ['checkerModel', 'checkerVia']) back(k, k in old)
  if (!v.model && !seen.models) back('model', old.agent === v.agent && 'model' in old)
  return out
}
/* pure:end */
const T = new URLSearchParams(location.search).get('t')
const q = (p) => p + (p.includes('?') ? '&' : '?') + 't=' + T
const $ = (id) => document.getElementById(id)
const api = (p, init) => fetch(q(p), init).then(async (r) => { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.error || ('HTTP ' + r.status)); return b })
const post = (p, body) => api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
const STATUS = { accepted: ['✓', 'Kept'], reverted: ['↩', 'Taken back'], regressed: ['!', 'Look at this'], iterating: ['●', 'Working'], baseline: ['●', 'Taking pictures'], interrupted: ['‖', 'Cut off'], pending: ['○', 'Waiting'], skipped: ['–', 'No change'], blocked: ['✕', 'Not finished'] }
const OUTCOME = { accepted: ['accepted', '✓', 'Kept'], rejected: ['reverted', '↩', 'Taken back'], capture_failed: ['reverted', '↩', 'Taken back'], no_change: ['skipped', '–', 'No change'], agent_failed: ['blocked', '✕', 'Agent stopped'] }
const PHASES = [['starting', 'Check your coding agent', 'Checking your coding agent'], ['worktree', 'Copy your project to its own branch', 'Copying your project'], ['install', 'Install its packages', 'Installing packages in the copy'], ['dev-server', 'Start your app', 'Starting your app'], ['mapping', 'Find the screens', 'Finding the screens'], ['working', 'Improve one screen at a time', 'Opening every screen once']]
const FINISHED = ['accepted', 'reverted', 'skipped', 'regressed', 'blocked']
let meta = null, runs = [], runId = null, state = null, selected = null, vp = 'mobile', diffOn = false, pick = null, view = 'side', cut = 50
const agentLog = {}, stepsFetched = new Set()
const logKey = (surface) => runId + ' ' + surface
const chipOf = ([cls, glyph, word], extra) => '<span class="chip s-' + cls + '"><span aria-hidden="true">' + glyph + '</span>' + esc(word) + (extra || '') + '</span>'
const chip = (st, extra) => chipOf([st, ...(STATUS[st] || ['', st])], extra)
const shot = (p) => q('/shot?run=' + encodeURIComponent(runId) + '&p=' + encodeURIComponent(p))
const cmdHtml = (c) => /^https?:/.test(c) ? '<a href="' + esc(c) + '" target="_blank" rel="noopener">' + esc(c) + '</a>' : '<code>' + esc(c) + '</code><button type="button" class="btn" data-copy="' + esc(c) + '">Copy</button>'
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-copy]')
  if (!b) return
  e.preventDefault()
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied' } catch { b.textContent = 'Select and copy it' }
  setTimeout(() => { b.textContent = 'Copy' }, 2000)
})

// ── Run view ───────────────────────────────────────────────────────────────
/** A run that ended mid-phase without saying so (process killed, machine slept). One this studio did not start is live while it checks in. */
function cutOff() { return !!state && !['done', 'failed'].includes(state.phase || 'starting') && !(meta && runId === meta.active) && quietMinutes() > 0 }
function isLive() { return !!state && !['done', 'failed'].includes(state.phase || 'starting') && !cutOff() }
function runIsDead() { return !!state && (state.phase === 'failed' || cutOff()) }
/** Minutes since the run last saved its state (it does every 30 s while alive); 0 while it is fresh. */
function quietMinutes() {
  const hb = state && (state.updatedAt || (state.current && state.current.heartbeatAt)), gap = hb ? Date.now() - Date.parse(hb) : 0
  return gap > 3 * 60000 ? Math.floor(gap / 60000) : 0
}
/** A screen the agent was on when the run died shows that, not "Working". */
function shownStatus(s) { return s.status === 'iterating' && runIsDead() ? 'interrupted' : wantsEyes(s) ? 'regressed' : s.status }
function resumable() { return !!(meta && meta.canResume && state && state.options && state.phase !== 'done') }
function renderStatus() {
  const box = $('status')
  if (!state) { box.hidden = true; return }
  box.hidden = false
  const live = isLive(), phase = state.phase || 'starting', total = state.surfaces.length
  const done = state.surfaces.filter((s) => FINISHED.includes(s.status)).length
  const empty = phase === 'done' && !total
  const advice = runIsDead() || empty ? stopAdvice(state, cutOff()) : null
  const kept = state.surfaces.some((x) => x.iterations.some((it) => it.outcome === 'accepted' && it.commitSha))
  const el = $('phase'), pd = $('phaseDetail')
  el.className = 'chip ' + (live ? 'p-live' : !advice ? 'p-done' : advice.tone === 'stopped' ? 'p-stopped' : 'p-failed')
  el.innerHTML = live ? '<span class="dot"></span>Running' : !advice ? '✓ Done' : advice.tone === 'stopped' ? '‖ Stopped' : '✕ Failed'
  let title, text
  if (live) {
    const cur = state.current && state.surfaces.find((s) => s.surface.key === state.current.surface)
    title = phase === 'reviewing' ? 'A second model looks at the results' : total ? 'Screen ' + Math.min(total, done + 1) + ' of ' + total + (cur ? ': ' + cur.surface.label : '') : (PHASES.find(([k]) => k === phase) || ['', '', 'Working'])[2]
    text = total ? sentence(cur ? String(state.phaseDetail || '').replace(cur.surface.label, '').replace(/^[,:\s]+/, '') : state.phaseDetail) + ' You can keep working: your own files are not touched.' : 'Getting ready. This is done once; the first pictures follow. You can keep working: your own files are not touched.'
    const quiet = quietMinutes()
    if (quiet) text = 'No sign of life for ' + quiet + ' min. The run may have stopped: look at the terminal that started it.'
  } else if (advice) { title = advice.title; text = advice.text } else { const w = doneWords(state); title = w.title; text = w.text }
  if (advice && advice.action === 'resume' && !resumable()) text = withoutResume(text) + (advice.command ? ' Then carry on in your project with: npx @mushi-mushi/ux run --resume ' + state.runId : ' To carry on, run this in your project:')
  $('headline').textContent = title
  if (pd.textContent !== text) pd.textContent = text
  pd.className = live && quietMinutes() ? 'warn' : ''
  const command = advice && (advice.command || (advice.action === 'resume' && !resumable() ? 'npx @mushi-mushi/ux run --resume ' + state.runId : ''))
  const cmdBox = $('nextCmd'), cmdNow = command ? cmdHtml(command) : ''
  cmdBox.hidden = !command
  if (cmdBox.dataset.c !== cmdNow) { cmdBox.dataset.c = cmdNow; cmdBox.innerHTML = cmdNow }
  const counts = {}
  for (const s of state.surfaces) counts[shownStatus(s)] = (counts[shownStatus(s)] || 0) + 1
  const seg = (k, color) => counts[k] ? '<i style="width:' + (counts[k] / Math.max(1, total) * 100) + '%;background:' + color + '" title="' + esc(STATUS[k][1]) + ' ' + counts[k] + '"></i>' : ''
  const meter = $('meter')
  meter.hidden = !total
  meter.innerHTML = seg('accepted', 'var(--ok)') + seg('regressed', 'var(--warn)') + seg('reverted', 'var(--bad)') + seg('skipped', 'var(--edge)') + seg('blocked', 'var(--edge)') + seg('iterating', 'var(--info)') + seg('interrupted', 'var(--warn)')
  meter.setAttribute('aria-label', done + ' of ' + total + ' screens finished')
  const parts = [({ 'claude-code': 'Claude Code', cursor: 'Cursor', codex: 'Codex', 'cursor-cloud': 'Cursor Cloud' })[state.agent] + (state.model ? ' · ' + state.model : '')]
  if (state.skill) parts.push('skill ' + state.skill.name)
  if (state.branch) parts.push('branch ' + state.branch)
  $('who').innerHTML = Object.entries(counts).map(([k, n]) => chip(k, ' ' + n)).join(' ') + (total ? ' &nbsp; ' : '') + parts.map(esc).join(' · ')
  const stop = $('stopBtn')
  stop.hidden = !(meta && meta.canStop && live && runId === meta.active)
  // Exactly one solid button: the next step.
  $('resumeBtn').hidden = !(advice && advice.action === 'resume' && resumable())
  $('changeBtn').hidden = !(advice && advice.action === 'change' && meta && meta.launcher)
  const prBtn = $('prBtn'), prLink = $('prLink')
  prBtn.hidden = !(meta && meta.canOpenPr && phase === 'done' && kept && (!state.pr || state.prBehind))
  if (!prBtn.disabled) prBtn.textContent = state.pr ? 'Send the newer changes' : (state.baseRef || '').startsWith('origin/mushi-ux/') ? 'Add to its pull request' : 'Open draft pull request'
  prLink.hidden = !state.pr
  prLink.className = prBtn.hidden ? 'btn primary' : 'btn'
  if (state.pr) { prLink.href = state.pr.url; prLink.textContent = 'Pull request #' + state.pr.number + (state.pr.added ? ' (added) ↗' : ' ↗') }
  const unsent = $('syncProblem')
  unsent.hidden = !state.syncProblem
  unsent.textContent = state.syncProblem ? 'Not all of this run is in the Mushi Mushi console: ' + state.syncProblem : ''
  // A mirrored run is reviewed and merged in the console; link straight to it.
  const consoleLink = $('consoleLink')
  consoleLink.hidden = !(meta && meta.consoleUrl && state.options && state.options.sync)
  if (!consoleLink.hidden) consoleLink.href = meta.consoleUrl + '/ux-runs?run=' + encodeURIComponent(state.runId)
  tick()
}
function tick() {
  if (!state || $('status').hidden) return
  // A dead run's clock stops at its last check-in instead of counting on.
  const end = state.finishedAt ? Date.parse(state.finishedAt) : runIsDead() ? Date.parse(state.updatedAt) : Date.now()
  $('clock').textContent = (isLive() ? 'running for ' : 'took ') + dur(end - Date.parse(state.createdAt))
  document.querySelectorAll('[data-since]').forEach((n) => { n.textContent = dur(Date.now() - Date.parse(n.dataset.since)) })
}
setInterval(tick, 1000)
// Events can be missing (a run started elsewhere, a dropped stream): re-read an unfinished run's state.
setInterval(() => { if (state && !$('runview').hidden && !['done', 'failed'].includes(state.phase || 'starting') && !document.hidden) loadState() }, 15000)

/** Getting ready, step by step, with how long each step took. */
function setupHtml() {
  const times = state.setup || {}, dead = runIsDead(), end = state.finishedAt || state.updatedAt
  const reached = state.phase === 'failed' || cutOff() ? Math.max(0, ...PHASES.map(([k], i) => (times[k] ? i : 0))) : PHASES.findIndex(([k]) => k === state.phase)
  const at = (i) => times[PHASES[i][0]]
  return '<h2>' + (dead ? 'How far it got' : 'Getting ready') + '</h2><ol class="setup">' + PHASES.map(([k, words], i) => {
    const cls = i < reached ? 'past' : i > reached ? '' : dead ? 'broke' : 'here'
    let next = null
    for (let j = i + 1; j < PHASES.length && !next; j++) next = at(j)
    const time = !at(i) || i > reached ? '' : cls === 'here' ? '<span data-since="' + esc(at(i)) + '"></span>' : dur(Date.parse((i < reached && next) || end) - Date.parse(at(i)))
    const what = cls === 'here' && state.phaseDetail ? '<small>' + esc(state.phaseDetail) + '</small>' : ''
    // The run always passes through these in order; one that left no time in the log was skipped.
    return '<li class="' + cls + '"' + (cls === 'here' ? ' aria-current="step"' : '') + '><span class="g" aria-hidden="true">' + (cls === 'past' ? '✓' : cls === 'broke' ? (state.stopped ? '‖' : '✕') : i + 1) + '</span><span>' + words + what + '</span><span class="sub">' + time + '</span></li>'
  }).join('') + '</ol>'
}
function nowHtml(s) {
  const c = state.current && state.current.surface === s.surface.key ? state.current : null
  if (shownStatus(s) === 'interrupted') return '<div class="now" style="border-color:var(--warn)"><strong>Cut off during attempt ' + (s.iterations.length + 1) + '</strong><span class="sub">Its half-done edit is thrown away and tried again when you resume.</span></div>'
  if (s.status !== 'iterating' && s.status !== 'baseline') return ''
  if (!c) return '<div class="now"><strong>' + (s.status === 'baseline' || !s.plan ? 'Looking at the screen and planning small steps' : 'Preparing the next step') + '</strong></div>'
  const step = s.plan && s.plan.steps.find((p) => p.status === 'pending')
  return '<div class="now"><span class="row"><strong>Now: ' + esc(step ? step.text : 'attempt ' + c.attempt) + '</strong></span><span class="sub"><span data-since="' + esc(c.startedAt) + '"></span>' + (c.timeoutMs ? ' of about ' + dur(c.timeoutMs) : '') + ' · ' + (c.steps ? many(c.steps, 'action') + ' so far' : 'reading the brief') + '</span>' +
    (c.lastStep ? '<span class="mono">' + esc(c.lastStep) + '</span>' : '') + (c.files && c.files.length ? '<span class="sub">Files changed: ' + c.files.slice(0, 6).map(esc).join(', ') + (c.files.length > 6 ? ' +' + (c.files.length - 6) + ' more' : '') + '</span>' : '') + '</div>'
}
/** Steps mode: the screen's plan as a checklist, the step being worked on marked. */
function planHtml(s) {
  if (!s.plan || !s.plan.steps || !s.plan.steps.length) return ''
  const now = shownStatus(s) === 'iterating' ? s.plan.steps.find((p) => p.status === 'pending') : null
  const MARK = { done: '✓', skipped: '–', failed: '↩', pending: '○' }, LABEL = { done: 'kept', skipped: 'not needed', failed: 'taken back', pending: 'to do' }
  return '<h3>Plan for this screen: ' + s.plan.steps.filter((p) => p.status === 'done').length + ' of ' + s.plan.steps.length + ' kept</h3><ol class="plan">' + s.plan.steps.map((p) => {
    const cur = p === now
    return '<li class="pl-' + (cur ? 'now' : p.status) + '"><span class="mark" aria-hidden="true">' + (cur ? '▶' : MARK[p.status]) + '</span><span>' + esc(p.text) + ' <span class="sub">(' + (cur ? 'now' : LABEL[p.status]) + ')</span></span></li>'
  }).join('') + '</ol>'
}
const figure = (cls, words, png, alt) => '<figure class="' + cls + '"><figcaption>' + words + '</figcaption><img alt="' + esc(alt) + '" src="' + shot(png) + '"></figure>'
function comparisonHtml(s, p, v) {
  if (!p.before) return '<p class="empty">' + (runIsDead() ? 'No picture was taken before the run stopped.' : 'The first picture appears when this screen’s turn comes.') + '</p>'
  if (!p.after) return '<div class="one">' + figure('', 'Before', p.before.png, s.surface.label + ' before') + '</div>'
  const label = p.kind === 'kept' ? '✓ After (kept)' : p.kind === 'moved' ? '! After another screen’s change' : '↩ Tried, then taken back', cls = p.kind === 'kept' ? 'better' : 'worse'
  if (view === 'changes' && p.attempt && p.step) return changesHtml(p.before, p.after, p.attempt, v)
  if (view === 'slider') return '<div class="compare" id="cmp" style="--cut:' + cut + '%"><img alt="Before" src="' + shot(p.before.png) + '"><img class="after" alt="After" src="' + shot(p.after.png) + '">' + (diffOn && p.step && p.attempt.diffPng[v] ? '<img class="diff" alt="Changed pixels" src="' + shot(p.attempt.diffPng[v]) + '">' : '') + '</div><input type="range" id="cut" min="0" max="100" value="' + cut + '" aria-label="Move the line between before and after"><p class="sub">Left of the line is before, right of it is after.</p>'
  return '<div class="pair">' + figure('', p.kind === 'moved' ? 'When it was kept' : 'Before', p.before.png, s.surface.label + ' before') + figure(cls, label, p.after.png, s.surface.label + ' after') + '</div>'
}
function wordsHtml(s, p, v) {
  if (!p.before) return ''
  if (!p.after || p.kind === 'moved') {
    const left = p.kind === 'moved' ? [] : [...problemsOf(p.before.probes)]
    return left.length ? '<h3>Problems measured before</h3><ul class="diffs">' + left.map(([t, n]) => '<li class="same"><span class="g" aria-hidden="true">•</span><span>' + esc(t) + (n > 1 ? ': ' + n : '') + '</span></li>').join('') + '</ul>' : ''
  }
  const list = differences(p.before.probes, p.after.probes), G = { good: '✓', worse: '✕', same: '=' }
  if (!list.some((d) => d.tone !== 'same')) list.unshift({ tone: 'same', text: p.kind === 'back' ? 'No measured difference on this screen size.' : list.length ? 'No measured problem got better or worse.' : 'No measured problems, before or after.' })
  if (p.step && p.attempt.pixelDiff[v] != null) list.push({ tone: 'same', text: share(p.attempt.pixelDiff[v]) })
  return '<h3>What was measured' + (p.step ? ' for this attempt' : '') + ' (' + (v === 'mobile' ? 'phone' : 'desktop') + ')</h3><ul class="diffs">' + list.map((d) => '<li class="' + d.tone + '"><span class="g" aria-hidden="true">' + G[d.tone] + '</span><span>' + esc(d.text) + '</span></li>').join('') + '</ul>'
}
function checkerLine(c) {
  if (c.error) return 'Second look (' + c.model + ') failed; the measurements decided.'
  return 'Second look (' + c.model + '): ' + (c.verdict === 'revert' ? 'preferred the version before' : c.verdict === 'keep' ? 'prefers the new version' : 'no clear preference') + '.'
}
function leadOf(s, p) {
  const st = shownStatus(s)
  if (p.step && pick != null) return 'Attempt ' + p.attempt.n + ': ' + (p.attempt.step ? p.attempt.step + ' ' : '') + attemptWords(s, p.attempt)
  if (s.status === 'regressed') { const m = String(s.note || '').match(/^(\d+)% .* after "(.+)" was kept/); return (m ? m[1] + '% of this screen looks different since the change to “' + m[2] + '” was kept.' : 'This screen looks different since another screen’s change was kept.') + ' Compare the two pictures. If the later one is wrong, undo that change before you merge.' }
  if (s.status === 'accepted') {
    const n = s.iterations.filter((i) => i.outcome === 'accepted').length, look = s.iterations.filter((i) => i.outcome === 'accepted' && i.needsReview)
    return many(n, 'change') + ' kept. ' + (look.length ? look.map((i) => 'Attempt ' + i.n + ': ' + attemptWords(s, i)).join(' ') : 'Below: the screen before the run, and with everything kept.')
  }
  if (st === 'reverted') return 'Every attempt was taken back, so the screen is as it was. ' + (p.attempt ? attemptWords(s, p.attempt).replace(/^(Got worse: )?/, (g) => (g ? 'The last time, this got worse: ' : 'About the last one: ')) : '')
  return st === 'iterating' || st === 'baseline' ? '' : s.note || (st === 'pending' ? 'This screen waits for its turn.' : '')
}
/** Redraws keep the person's place: focus, open boxes and scroll. */
function keepPlace(box, draw) {
  const a = document.activeElement, id = box.contains(a) && (a.id ? '#' + CSS.escape(a.id) : a.dataset && Object.keys(a.dataset).length ? Object.entries(a.dataset).map(([k, v]) => '[data-' + k + '="' + CSS.escape(v) + '"]').join('') : '')
  const open = [...box.querySelectorAll('details[open][data-d]')].map((d) => d.dataset.d), x = box.scrollLeft
  draw()
  for (const d of box.querySelectorAll('details[data-d]')) if (open.includes(d.dataset.d)) d.open = true
  box.scrollLeft = x
  const again = id && box.querySelector(id)
  if (again) again.focus({ preventScroll: true })
}
const drawn = new WeakMap()
/** Nothing changed: leave the page alone (no flicker, no lost text selection). */
function draw(box, html, wire) {
  if (drawn.get(box) === html) return
  keepPlace(box, () => { box.innerHTML = html }); drawn.set(box, html); wire()
}
function renderRun() {
  if ($('runview').hidden) return
  renderStatus()
  const list = $('list'), box = $('detail')
  $('runview').classList.toggle('solo', !state || !state.surfaces.length)
  if (!state) { draw(list, '', () => {}); draw(box, '<p class="empty">This run has no saved state. Pick another run above, or start a new one.</p>', () => {}); return }
  const cur = state.current && state.current.surface
  const s = state.surfaces.find((x) => x.surface.key === selected) || state.surfaces.find((x) => x.surface.key === cur) || state.surfaces[0]
  if (!s) {
    draw(box, setupHtml() + (state.error ? '<h3>The message</h3><pre>' + esc(state.error) + '</pre>' : ''), () => {})
    return tick()
  }
  const here = s.surface.key
  draw(list, state.surfaces.map((x) => {
    const p = picturesOf({ ...x, status: x.status === 'regressed' ? 'accepted' : x.status }, 'mobile', null), png = p.kind === 'kept' ? p.after.png : p.before && p.before.png
    return '<button type="button" data-k="' + esc(x.surface.key) + '" aria-current="' + (x === s) + '">' + (png ? '<img alt="" loading="lazy" src="' + shot(png) + '">' : '<span class="noimg"></span>') + '<span><span class="label">' + esc(x.surface.label) + '</span>' + chip(shownStatus(x)) + '</span></button>'
  }).join(''), () => list.querySelectorAll('button').forEach((b) => b.onclick = () => { selected = b.dataset.k; pick = null; renderRun() }))
  const moved = s.status === 'regressed' && pick == null, v = moved ? 'desktop' : vp, p = picturesOf(s, v, pick)
  let html = '<div class="row"><h2>' + esc(s.surface.label) + '</h2>' + chip(shownStatus(s)) + '</div><div class="sub mono">' + esc(s.surface.path) + (s.surface.steps.length ? ' › ' + esc(s.surface.steps.map((x) => x.label).join(' › ')) : '') + '</div>'
  const lead = leadOf(s, p)
  if (lead) html += '<p class="lead">' + esc(lead) + '</p>'
  html += '<div class="toolbar">' + (moved || !p.before ? '' : '<div class="seg" role="group" aria-label="Screen size">' + [['mobile', 'Phone'], ['desktop', 'Desktop']].map(([k, l]) => '<button type="button" data-vp="' + k + '" aria-pressed="' + (k === vp) + '">' + l + '</button>').join('') + '</div>')
  if (p.after) html += '<div class="seg" role="group" aria-label="How to compare">' + [['side', 'Side by side'], ['slider', 'Slider'], ...(p.step ? [['changes', 'Zoom on changes']] : [])].map(([k, l]) => '<button type="button" data-view="' + k + '" aria-pressed="' + (k === view || (k === 'side' && view === 'changes' && !p.step)) + '">' + l + '</button>').join('') + '</div>'
  if (p.after && view === 'slider' && p.step) html += '<label class="check"><input type="checkbox" id="diff"' + (diffOn ? ' checked' : '') + '> Mark changed pixels</label>'
  if (pick != null) html += '<button type="button" class="btn" data-result="1">Back to the result</button>'
  html += '</div><div class="split ' + v + '"><div>' + comparisonHtml(s, p, v) + '</div><div class="side">' + nowHtml(s) + wordsHtml(s, p, v) + planHtml(s)
  if (s.iterations.length) html += '<h3>Every attempt</h3><div class="attempts">' + s.iterations.map((i) => {
    const a = i.after[v] || i.after.desktop || i.after.mobile
    return '<button type="button" class="att" data-n="' + i.n + '" aria-pressed="' + (pick === i.n) + '"' + (a ? '' : ' disabled') + '>' + (a ? '<img alt="" loading="lazy" src="' + shot(a.png) + '">' : '') + '<span class="body"><span class="row"><strong>Attempt ' + i.n + '</strong>' + chipOf(OUTCOME[i.outcome] || ['skipped', '–', i.outcome]) + '</span>' + (i.step ? '<span>' + esc(i.step) + '</span>' : '') + '<span class="' + (i.needsReview ? 'warn' : 'sub') + ' why">' + esc(attemptWords(s, i)) + '</span>' + (i.checker && i.checker.verdict !== 'revert' ? '<span class="sub">' + esc(checkerLine(i.checker)) + '</span>' : '') + '<span class="sub">took ' + dur(i.durationMs) + '</span></span></button>'
  }).join('') + '</div>'
  const jv = (s.judge || []).find((x) => x.viewport === v)
  if (jv) html += '<h3>Second opinion by ' + esc(jv.model) + '</h3><p class="lead">' + esc(jv.error || ('Prefers ' + (jv.preferred === 'tie' ? 'neither' : jv.preferred === 'after' ? 'the new version' : 'the original') + ' (' + jv.confidence + ' confidence). ' + jv.summary)) + '</p>'
  if (['iterating', 'interrupted'].includes(shownStatus(s))) html += '<details class="steps" data-d="live"><summary>What the agent is doing, line by line</summary><pre id="agentout" tabindex="0"></pre></details>'
  for (const i of s.iterations) if (i.logTail) html += '<details class="steps" data-d="a' + i.n + '"><summary>What the agent did in attempt ' + i.n + '</summary><pre tabindex="0">' + esc(i.logTail) + '</pre></details>'
  html += '</div></div>'
  draw(box, html, () => {
    box.querySelectorAll('[data-vp]').forEach((b) => b.onclick = () => { vp = b.dataset.vp; renderRun() })
    box.querySelectorAll('[data-view]').forEach((b) => b.onclick = () => { view = b.dataset.view; renderRun() })
    box.querySelectorAll('.att[data-n]').forEach((b) => b.onclick = () => { selected = here; pick = Number(b.dataset.n); renderRun(); $('detail').scrollIntoView({ block: 'nearest' }) })
    box.querySelectorAll('[data-result]').forEach((b) => b.onclick = () => { pick = null; renderRun() })
    const d = $('diff'); if (d) d.onchange = () => { diffOn = d.checked; renderRun() }
    const c = $('cut'); if (c) c.oninput = () => { cut = c.value; $('cmp').style.setProperty('--cut', cut + '%') }
    // The picture of a screen that moved is missing in older runs.
    if (moved) box.querySelectorAll('figure.worse img').forEach((im) => { im.onerror = () => im.parentElement.remove() })
  })
  agentOut(here)
  // After a reload the live stream has nothing yet: read the saved steps once.
  const k = logKey(here)
  if (s.status === 'iterating' && !(agentLog[k] || []).length && !stepsFetched.has(k)) {
    stepsFetched.add(k)
    api('/api/steps?run=' + encodeURIComponent(runId) + '&surface=' + encodeURIComponent(here)).then(({ lines }) => { if (lines.length && !(agentLog[k] || []).length) { agentLog[k] = lines; if (k === logKey(here)) agentOut(here) } }).catch(() => {})
  }
  tick()
}
function agentOut(surface) {
  const o = $('agentout')
  if (!o) return
  const text = (agentLog[logKey(surface)] || []).slice(-80).join('\n') || 'Lines appear here as the agent reads and edits files.'
  if (o.textContent !== text) { o.textContent = text; o.scrollTop = o.scrollHeight }
}
// ── Zoom on changes ────────────────────────────────────────────────────────
const changeCache = {}
/** One changed area as a zoomed crop of a screenshot (CSS sprite maths, no canvas). */
function cropHtml(png, box, size, label) {
  const sx = box.w >= size.width ? 0 : (box.x / (size.width - box.w)) * 100
  const sy = box.h >= size.height ? 0 : (box.y / (size.height - box.h)) * 100
  const style = 'aspect-ratio:' + box.w + '/' + box.h + ';background-image:url(&quot;' + shot(png) + '&quot;);background-size:' + (size.width / box.w) * 100 + '% auto;background-position:' + sx + '% ' + sy + '%'
  return '<figure><figcaption>' + esc(label) + '</figcaption><div class="crop" role="img" aria-label="' + esc(label) + '" style="' + style + '"></div></figure>'
}
function changesHtml(prev, after, it, v) {
  let ch = it.changes && it.changes[v]
  if (!ch && it.diffPng && it.diffPng[v]) {
    // An older attempt: work the areas out from its saved diff image once.
    const key = runId + ' ' + it.diffPng[v]
    ch = changeCache[key]
    if (!ch) {
      if (!changeCache[key + '?']) {
        changeCache[key + '?'] = true
        api('/api/changes?run=' + encodeURIComponent(runId) + '&p=' + encodeURIComponent(it.diffPng[v])).then((c) => { changeCache[key] = c; renderRun() }).catch(() => {})
      }
      return '<p class="empty">Finding the changed areas…</p>'
    }
  }
  if (!ch) return '<p class="empty">No change areas were saved for this attempt. Use Side by side.</p>'
  if (!ch.boxes.length) return '<p class="empty">Nothing visible changed on this screen in this attempt.</p>'
  return '<div class="changes">' + ch.boxes.map((b, i) => '<div>' + (ch.boxes.length > 1 ? '<h4>Change ' + (i + 1) + '</h4>' : '') + '<div class="pair">' + cropHtml(prev.png, b, ch, 'Before') + cropHtml(after.png, b, ch, 'After') + '</div></div>').join('') + '</div>'
}
async function loadState() {
  const id = runId, next = id ? await api('/api/state?run=' + id).catch(() => undefined) : null
  if (id !== runId) return
  if (next !== undefined) state = next
  renderRun()
}
async function loadRuns() {
  runs = (await api('/api/runs')).runs
  const sel = $('runPick')
  const when = (r) => new Date(r.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  sel.innerHTML = '<option value="">Earlier runs (' + runs.length + ')</option>' + runs.map((r) => '<option value="' + esc(r.runId) + '">' + esc(when(r)) + ' · ' + (r.total ? r.done + ' of ' + many(r.total, 'screen') : r.phase === 'failed' ? 'did not start' : 'no screens') + '</option>').join('')
  sel.hidden = !runs.length
  sel.value = runId || ''
}
function showRun(id) {
  runId = id; selected = null; pick = null; state = null
  $('launcher').hidden = true
  $('runview').hidden = false
  $('logbox').hidden = false
  $('newBtn').hidden = !(meta && meta.launcher)
  $('runPick').value = id
  $('pressError').textContent = ''
  const logEl = $('runlog')
  logEl.textContent = ''
  history.replaceState(null, '', '?t=' + T + '&run=' + id)
  loadState()
  // The saved log first (past runs, a restarted studio), then live lines arrive over events.
  api('/api/log?run=' + id).then(({ lines }) => { if (runId === id) { logEl.textContent = lines.join('\n'); logEl.scrollTop = logEl.scrollHeight } }).catch(() => {})
}
$('runPick').onchange = (e) => { if (e.target.value) showRun(e.target.value) }

// ── Launcher ───────────────────────────────────────────────────────────────
let options = null, models = null
const phone = (fill, extra) => '<rect x="26" y="4" width="68" height="92" rx="9" fill="var(--panel)" stroke="var(--fg)" stroke-width="2.5"/><rect x="36" y="16" width="34" height="6" rx="3" fill="var(--fg)"/><rect x="36" y="28" width="48" height="5" rx="2.5" fill="var(--line)"/><rect x="36" y="38" width="42" height="5" rx="2.5" fill="var(--line)"/>' + fill + (extra || '')
const pic = (inner) => '<svg viewBox="0 0 120 100" aria-hidden="true">' + inner + '</svg>'
const INTRO = '<section class="intro"><h2>Let your coding agent polish your app’s screens</h2><p>You get a branch with only the changes that passed the check.</p>' +
  '<ol class="story"><li>' + pic(phone('<rect x="36" y="76" width="16" height="8" rx="2" fill="var(--edge)"/><circle cx="44" cy="80" r="11" fill="none" stroke="var(--bad)" stroke-width="2.5"/>')) + 'It takes a picture of a screen and measures it.</li>' +
  '<li>' + pic(phone('<rect x="36" y="70" width="48" height="16" rx="5" fill="none" stroke="var(--info)" stroke-width="2.5" stroke-dasharray="5 4"/>', '<path d="M76 62l22-22 9 9-22 22-12 3z" fill="var(--info)"/>')) + 'Your agent makes one small change.</li>' +
  '<li>' + pic(phone('<rect x="36" y="70" width="48" height="16" rx="5" fill="var(--ok)"/>', '<circle cx="96" cy="24" r="15" fill="var(--ok)"/><path d="M89 24l5 6 9-11" fill="none" stroke="var(--panel)" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>')) + 'It measures again. What got worse is taken back, the rest is kept.</li></ol>' +
  '<ul class="facts"><li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z"/><path d="M8.500 12l2.500 2.500 4.500-5"/></svg><div><b>Your files are not touched</b><span>The work happens in a copy, on its own branch. Nothing is merged for you.</span></div></li>' +
  '<li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2.500" y="5" width="19" height="14" rx="2.500"/><path d="M2.500 10h19"/></svg><div><b>Mushi Mushi charges nothing for this</b><span id="i-pays">It runs on your computer and uses your coding agent’s own plan.</span></div></li></ul></section>'
const agentOf = () => { const f = $('f-agent'); return ((options && options.agents) || []).find((a) => a.name === (f && f.value)) || null }
/** The first things a run cannot do without, with the command that fixes each. */
function noAgentHtml(agents) {
  const can = agents.filter((a) => a.install)
  return '<div class="card"><h2>First: install a coding agent</h2><p class="note">The changes are made by a coding agent on this computer. None was found. Install one of these in a terminal, sign in, then check again.</p>' +
    can.map((a) => '<div class="f"><b>' + esc(a.label) + '</b><div class="cmd">' + cmdHtml(a.install) + '</div></div>').join('') +
    '<div class="go"><button type="button" class="btn primary big" id="f-again">Check again</button></div></div>'
}
async function openLauncher(keep) {
  runId = null; state = null
  for (const id of ['runview', 'logbox', 'status', 'newBtn']) $(id).hidden = true
  $('runPick').value = ''
  history.replaceState(null, '', '?t=' + T)
  const box = $('launcher')
  box.hidden = false
  // What it does and the button are there at once; the checks below take up to 20 seconds.
  box.innerHTML = '<div class="form">' + INTRO + '<div class="card" aria-busy="true"><h2>Checking your project</h2><p class="note" role="status">Looking for your coding agent, the command that starts your app, and its pages. <span data-since="' + new Date().toISOString() + '"></span></p><div class="go"><button class="btn primary big" disabled>Start</button></div></div></div>'
  const clock = setInterval(() => box.querySelectorAll('[data-since]').forEach((n) => { n.textContent = dur(Date.now() - Date.parse(n.dataset.since)) }), 1000)
  options = await api('/api/options').catch((e) => ({ error: e.message }))
  clearInterval(clock)
  if (runId) return
  const again = () => { const b = $('f-again'); if (b) b.onclick = () => openLauncher(keep) }
  if (options.error) {
    box.innerHTML = '<div class="form">' + INTRO + '<div class="card"><h2>Your project could not be read</h2><pre>' + esc(options.error) + '</pre><div class="go"><button type="button" class="btn primary big" id="f-again">Check again</button></div></div></div>'
    return again()
  }
  const agents = options.agents || []
  if (!agents.some((a) => a.installed)) { box.innerHTML = '<div class="form">' + INTRO + noAgentHtml(agents) + '</div>'; return again() }
  const last = keep || options.last || {}, first = !options.last && !options.lastRun && !keep
  // A remembered agent that is gone or signed out gives way to one that works.
  const wanted = agents.some((a) => a.name === last.agent && a.installed && a.signedIn !== false) ? last.agent : options.defaultAgent
  const agentOpt = (a) => '<option value="' + esc(a.name) + '"' + (a.name === wanted ? ' selected' : '') + (a.installed ? '' : ' disabled') + '>' + esc(a.label) + (a.installed ? '' : ' (' + esc((a.note || 'not found').replace(/\x60/g, '')) + ')') + '</option>'
  const ref = (options.refs || []).some((r) => r.ref === last.baseRef) ? last.baseRef : options.defaultRef
  const refOpt = (r) => '<option value="' + esc(r.ref) + '"' + (r.ref === ref ? ' selected' : '') + '>' + esc(r.label) + '</option>'
  const lastPaths = last.startPaths || (options.lastRun ? options.lastRun.startPaths : [])
  const whole = lastPaths.length === 0, on = (v) => (v ? ' checked' : '')
  box.innerHTML = '<form class="form" id="lf" novalidate>' + INTRO +
    '<div class="card"><h2>' + (first ? 'Ready for a first try' : 'New run') + '</h2>' +
      '<label class="f"><span>Coding agent that does the work</span><select id="f-agent">' + agents.map(agentOpt).join('') + '</select></label>' +
      '<div class="problem" id="f-signin" hidden></div>' +
      '<label class="f"><span>Command that starts your app</span><input type="text" id="f-dev" class="mono" list="f-devs" autocomplete="off" spellcheck="false" aria-describedby="f-dev-note"><datalist id="f-devs">' + (options.devCommands || []).map((d) => '<option value="' + esc(d) + '">').join('') + '</datalist><span class="note" id="f-dev-note"></span></label>' +
      '<div class="f"><b id="f-scope-name">Screens to work on</b><div class="choice" role="radiogroup" aria-labelledby="f-scope-name">' +
        '<label><input type="radio" name="f-scope" value="whole"' + on(whole) + '><span id="f-whole">The first ones it finds</span></label>' +
        '<label><input type="radio" name="f-scope" value="pages"' + on(!whole) + '><span>Pages I pick</span></label></div></div>' +
      '<div id="f-pages-box" class="f"' + (whole ? ' hidden' : '') + '>' +
        '<label class="f"><span>Pages, with commas between them</span><input type="text" id="f-paths" autocomplete="off" placeholder="/, /pricing" value="' + esc(lastPaths.join(', ')) + '"></label>' +
        '<div class="pills" id="f-route-pills">' + (options.routes || []).slice(0, 40).map((r) => '<button type="button" class="pill" data-r="' + esc(r) + '" aria-pressed="false">' + esc(r) + '</button>').join('') + '</div>' +
        '<label class="check"><input type="checkbox" id="f-crawl"' + on(last.crawl) + '> Also follow the links on these pages</label></div>' +
      '<div class="uses" id="f-estimate"></div>' +
      '<div class="go"><button class="btn primary big" id="f-start" type="submit">▶ Start</button><span class="err" id="f-error" role="alert"></span></div>' +
      '<details class="more" id="f-more"><summary>More choices</summary><div>' +
        '<div class="grid three"><label class="f"><span>Screens at most</span><input type="number" id="f-max" min="1" max="100" value="' + (last.maxSurfaces || (first ? 3 : 8)) + '"></label>' +
        '<label class="f"><span>Changes per screen</span><input type="number" id="f-iter" min="1" max="5" value="' + (last.iterations || (first ? 3 : 4)) + '"></label>' +
        '<label class="f"><span>Minutes per change</span><input type="number" id="f-timeout" min="1" max="60" value="' + (last.timeoutMin || 8) + '"></label></div>' +
        '<div class="grid"><label class="f"><span>Model</span><select id="f-model"><option>Loading…</option></select></label>' +
        '<label class="f" id="f-custom-wrap" hidden><span>Model id</span><input type="text" id="f-custom" placeholder="e.g. grok-4.7" autocomplete="off"></label>' +
        '<button type="button" class="btn" id="f-refresh">Refresh the list</button></div><div class="params" id="f-params"></div><div class="note" id="f-model-note"></div><div class="note" id="f-account"></div>' +
        '<label class="f"><span>Second look at each kept change</span><select id="f-checker">' + checkerOptions(agents, last) + '</select><span class="note">Another model compares before and after twice, and takes the change back when it prefers the old version both times. About $0.20 to $0.50 of Claude usage for each change it looks at.</span></label>' +
        '<label class="f"><span>Start from</span><select id="f-base">' + (options.refs || [{ ref: 'HEAD', label: 'HEAD' }]).map(refOpt).join('') + '</select></label>' +
        '<h3>What the agent looks for</h3><div class="grid"><label class="f"><span>Add a skill (' + esc(options.skillsRepo || 'skills package') + ')</span><select id="f-skill"><option value="">Add a skill…</option></select></label>' +
        '<label class="f"><span>Or your own SKILL.md or folder</span><input type="text" id="f-skill-path" placeholder="./skills/my-skill" autocomplete="off"></label></div>' +
        '<div class="pills" id="f-chain" aria-label="Skills, in order"></div><div class="pills" id="f-next"></div><div class="note" id="f-skill-note"></div>' +
        '<label class="check"><input type="checkbox" id="f-steps"' + on(last.steps !== false) + '> Plan each screen first, then make one small change at a time (recommended)</label>' +
        '<label class="check"><input type="checkbox" id="f-invisible"' + on(last.keepInvisible !== false) + '> Keep changes a picture cannot show (motion, press feedback) and mark them for you to read</label>' +
        '<label class="f"><span>Leave out of the pictures and checks (CSS selectors, one per line)</span><textarea id="f-ignore" rows="2" autocomplete="off" spellcheck="false" placeholder=".dev-badge">' + esc((last.ignore || []).join('\n')) + '</textarea><span class="note">Developer overlays and the Mushi Mushi button are left out already.</span></label>' +
        '<h3>After the run</h3>' +
        '<label class="check"><input type="checkbox" id="f-judge"' + (options.judgeAvailable ? on('judgeModel' in last || options.last ? last.judgeModel : true) : ' disabled') + '> <span>Written review of the kept changes by this model' + (options.judgeAvailable ? ', paid with your Anthropic API key' : ' (needs ANTHROPIC_API_KEY in this terminal)') + '</span></label><input type="text" id="f-judge-model" aria-label="Model of the written review" value="' + esc(last.judgeModel || options.judgeModel || '') + '"' + (options.judgeAvailable ? '' : ' hidden') + '>' +
        '<label class="check"><input type="checkbox" id="f-sync"' + (options.syncAvailable ? on(last.sync) : ' disabled') + '> <span>Show the run in the Mushi Mushi console too<br><span class="note">' + rich(options.syncNote || '') + '</span></span></label>' +
      '</div></details></div></form>'
  const dev = $('f-dev')
  dev.value = last.devCommand || (options.devCommands || [])[0] || ''
  dev.oninput = devNote
  syncPills()
  $('f-paths').oninput = syncPills
  box.querySelectorAll('input[name=f-scope]').forEach((r) => r.onchange = () => { $('f-pages-box').hidden = scope() !== 'pages'; estimate() })
  for (const id of ['f-max', 'f-iter', 'f-timeout', 'f-steps', 'f-crawl', 'f-checker', 'f-base', 'f-judge']) $(id).addEventListener('input', estimate)
  box.querySelectorAll('.pill').forEach((p) => p.onclick = () => {
    const input = $('f-paths'), set = new Set(paths())
    set.has(p.dataset.r) ? set.delete(p.dataset.r) : set.add(p.dataset.r)
    input.value = [...set].join(', '); syncPills()
  })
  $('f-agent').onchange = () => { signIn(); estimate(); loadModels(false, last) }
  $('f-refresh').onclick = () => loadModels(true, last)
  $('f-model').onchange = () => renderParams(last)
  $('f-custom').oninput = loadAccount
  $('lf').onsubmit = (e) => { e.preventDefault(); start() }
  devNote(); signIn(); estimate()
  if (keep || !dev.value) { dev.focus({ preventScroll: !keep }); dev.select() }
  loadModels(false, last)
  loadSkills(last.skill)
}
function devNote() {
  const v = $('f-dev').value.trim(), n = $('f-dev-note')
  let text = '', warn = false
  if (!v) { warn = true; text = (options.devWarning && !(options.devCommands || []).length ? options.devWarning : 'No start command was found in package.json.') + ' Type the one you use, with {port} where the port number goes, for example: npm run dev -- --port {port}' }
  else if (!v.includes('{port}')) { warn = true; text = 'Put {port} where the port number goes, so the copy does not collide with an app you already have open.' }
  else if (options.lastRun && options.lastRun.devCommand === v) text = '✓ This command worked in an earlier run.'
  else text = '{port} becomes a free port number. ' + (options.devWarning || '')
  n.textContent = text; n.className = warn ? 'note warn' : 'note'
}
function signIn() {
  const a = agentOf(), box = $('f-signin'), out = !!(a && a.signedIn === false)
  box.hidden = !out
  $('f-start').classList.toggle('primary', !out)
  $('f-start').textContent = out ? 'Start anyway' : '▶ Start'
  if (!out) { box.innerHTML = ''; return }
  box.innerHTML = '<h3>' + esc(a.label) + ' is not signed in</h3><p>Run this in a terminal, then check again.</p><div class="cmd">' + cmdHtml(a.login) + '</div><button type="button" class="btn primary" id="f-again">Check again</button>'
  $('f-again').onclick = () => openLauncher(keptForm(formValues(), options.last, { checker: !!$('f-checker').querySelector('option[value^="claude-code|"]'), models: !!(models && models.models.length && $('f-model').options.length > 1) }))
}
function checkerOptions(agents, last) {
  const claude = agents.some((a) => a.name === 'claude-code' && a.installed && a.signedIn !== false)
  const opts = [['', 'None: the measurements alone decide']]
  if (claude) opts.push(['claude-code|claude-opus-5-5', 'Claude Opus 5.5, through Claude Code'], ['claude-code|claude-sonnet-5-5', 'Claude Sonnet 5.5, through Claude Code (cheaper)'])
  if (options.judgeAvailable) opts.push(['anthropic-api|claude-opus-5-5', 'Claude Opus 5.5, with your Anthropic API key'])
  const want = checkerWanted(last, claude)
  return opts.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === want ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + (claude ? '' : '<option disabled>Claude Code is needed for a second look</option>')
}
function checkerPick() {
  const v = $('f-checker').value
  if (!v) return { model: null, via: 'claude-code' }
  const [via, model] = v.split('|')
  return { model, via }
}
const scope = () => { const r = document.querySelector('input[name=f-scope]:checked'); return r ? r.value : 'whole' }
const paths = () => $('f-paths').value.split(',').map((x) => x.trim()).filter(Boolean).map((x) => (x.startsWith('/') ? x : '/' + x))
const num = (id, d) => { const n = parseInt($(id).value, 10); return Number.isFinite(n) && n > 0 ? n : d }
function estimate() {
  const max = num('f-max', 3), picked = scope() === 'pages' ? paths().length : 0
  const screens = picked && !$('f-crawl').checked ? Math.min(max, picked) : max
  const c = costOf({ screens, tries: num('f-iter', 3), minutes: num('f-timeout', 8), steps: $('f-steps').checked, checker: checkerPick().model })
  $('f-whole').textContent = max === 1 ? 'The home page only' : 'The first ' + max + ' it finds'
  const who = payer(agentOf()), left = options.uncommitted || 0, base = $('f-base').value
  const from = base === 'HEAD' ? 'your last commit' + (options.head && options.head !== 'HEAD' ? ' on ' + options.head : '') : base
  $('f-estimate').innerHTML =
    '<span>Uses <b>' + esc(who) + '</b>: up to <b>' + many(c.tries, 'small change') + '</b> on ' + many(screens, 'screen') + ', at most <b>' + dur(c.worst * 60000) + '</b> of agent time. Stop any time.</span>' +
    (c.money ? '<span class="note">The second look by Claude adds about $0.20 to $0.50 of usage for each kept change, at most about $' + Math.ceil(c.money[1]) + '. Switch it off under More choices.</span>' : '') +
    ($('f-judge').checked ? '<span class="note">The written review at the end is billed to your Anthropic API key. Switch it off under More choices.</span>' : '') +
    '<span class="' + (left ? 'warn' : 'note') + '">Works from ' + esc(from) + '.' + (left ? ' ' + many(left, 'file') + ' you have not committed ' + (left === 1 ? 'is' : 'are') + ' left out' + (base === 'HEAD' ? ': commit first if the run should see ' + (left === 1 ? 'it' : 'them') + '.' : ', and so is every commit you have not pushed. To include your own work, commit it and choose “Your last commit” under More choices, Start from.') : '') + '</span>'
  $('i-pays').textContent = 'It runs on your computer and uses ' + who + '.'
}
const accounts = {}
async function loadAccount() {
  const agent = $('f-agent').value
  if (agent !== 'cursor') { $('f-account').textContent = ''; return }
  // The CLI call takes a second or two; a model change only redraws.
  accounts[agent] = accounts[agent] || api('/api/account?agent=' + encodeURIComponent(agent)).catch(() => ({ account: null }))
  const a = (await accounts[agent]).account, box = $('f-account')
  if (!box || $('f-agent').value !== agent || !a) return
  box.innerHTML = 'Signed in as <b>' + esc(a.email || 'your account') + '</b>' + (a.plan ? ' (' + esc(a.plan) + ' plan)' : '') + '.' + (a.usageUrl ? ' Cursor does not say how much is left: <a href="' + esc(a.usageUrl) + '" target="_blank" rel="noopener">see your usage page ↗</a>.' : '')
}
function syncPills() {
  const set = new Set(paths())
  document.querySelectorAll('#f-route-pills .pill').forEach((p) => p.setAttribute('aria-pressed', String(set.has(p.dataset.r))))
  if ($('f-estimate') && options) estimate()
}
async function loadModels(force, last) {
  const agent = $('f-agent').value, sel = $('f-model'), note = $('f-model-note')
  sel.innerHTML = '<option value="">Loading…</option>'; note.textContent = ''
  const got = await api('/api/models?agent=' + encodeURIComponent(agent) + (force ? '&fresh=1' : '')).catch((e) => ({ models: [], note: e.message }))
  // Another agent was picked, or the form was left, while this list loaded.
  if (!sel.isConnected || $('f-agent').value !== agent) return
  models = got
  const lastModel = (last.agent === agent && last.model) ? last.model.split('?')[0] : null
  const def = models.models.find((m) => m.id === lastModel) || (last.agent === agent && 'model' in last ? null : models.models.find((m) => m.isDefault))
  sel.innerHTML = '<option value="">The agent’s own default</option>' + models.models.map((m) => '<option value="' + esc(m.id) + '"' + (def && def.id === m.id ? ' selected' : '') + '>' + esc(m.label === m.id ? m.id : m.label + ' (' + m.id + ')') + '</option>').join('') + '<option value="__custom">Another model id…</option>'
  note.innerHTML = rich(models.note || '')
  note.className = models.source === 'none' && models.note ? 'note warn' : 'note'
  if (lastModel && !def) { sel.value = '__custom'; $('f-custom').value = lastModel }
  renderParams(last)
}
function renderParams(last) {
  const id = $('f-model').value
  $('f-custom-wrap').hidden = id !== '__custom'
  const m = models && models.models.find((x) => x.id === id), was = new URLSearchParams((last.model || '').split('?')[1] || '')
  $('f-params').innerHTML = (m && m.params ? m.params : []).map((p) => '<label class="f"><span>' + esc(p.label) + '</span><select data-param="' + esc(p.id) + '"><option value="">default</option>' + p.values.map((v) => '<option value="' + esc(v.value) + '"' + (was.get(p.id) === v.value ? ' selected' : '') + '>' + esc(v.label) + '</option>').join('') + '</select></label>').join('')
  loadAccount()
}
function modelSpec() {
  const id = $('f-model').value
  const base = id === '__custom' ? $('f-custom').value.trim() : id
  if (!base) return null
  const params = [...document.querySelectorAll('[data-param]')].filter((s) => s.value).map((s) => s.dataset.param + '=' + s.value)
  return params.length ? base + '?' + params.join('&') : base
}
let chain = [], knownSkills = new Set()
async function loadSkills(last) {
  const sel = $('f-skill'), note = $('f-skill-note')
  chain = []
  const own = !!last && /[\\/.]/.test(last)
  if (own) $('f-skill-path').value = last
  // Until the list is here (or when it cannot be read), a remembered skill still counts.
  else chain = (last || '').split(',').map((x) => x.trim()).filter(Boolean)
  renderChain()
  try {
    const { skills } = await api('/api/skills')
    if (!sel.isConnected) return
    knownSkills = new Set(skills.map((s) => s.name))
    const groups = {}
    for (const s of skills) (groups[s.group || 'Skills'] = groups[s.group || 'Skills'] || []).push(s.name)
    sel.innerHTML = '<option value="">Add a skill…</option>' + Object.entries(groups).map(([g, names]) => '<optgroup label="' + esc(g) + '">' + names.map((n) => '<option>' + esc(n) + '</option>').join('') + '</optgroup>').join('')
    chain = chain.filter((x) => knownSkills.has(x))
  } catch (e) { note.textContent = e.message; note.className = 'note warn' }
  sel.onchange = () => { if (sel.value && !chain.includes(sel.value) && chain.length < 5) chain.push(sel.value); sel.value = ''; renderChain() }
  renderChain()
}
const relatedCache = {}
async function renderChain() {
  const box = $('f-chain'), next = $('f-next')
  box.innerHTML = chain.length
    ? chain.map((n, i) => '<button type="button" class="pill" aria-pressed="true" data-rm="' + esc(n) + '" title="Remove">' + (i + 1) + '. ' + esc(n) + ' ×</button>').join('')
    : '<span class="note">None: the agent follows the built-in guidance for clear, usable screens.</span>'
  box.querySelectorAll('[data-rm]').forEach((b) => b.onclick = () => { chain = chain.filter((x) => x !== b.dataset.rm); renderChain() })
  next.innerHTML = ''
  const lastSkill = lastOf(chain)
  if (!lastSkill || chain.length >= 5) return
  relatedCache[lastSkill] = relatedCache[lastSkill] || api('/api/skill?name=' + encodeURIComponent(lastSkill)).catch(() => ({ related: [] }))
  const { related } = await relatedCache[lastSkill]
  const offer = (related || []).filter((n) => knownSkills.has(n) && !chain.includes(n)).slice(0, 6)
  if (lastOf(chain) !== lastSkill) return
  next.innerHTML = offer.length ? '<span class="note">Often used after ' + esc(lastSkill) + ':</span>' + offer.map((n) => '<button type="button" class="pill" data-add="' + esc(n) + '">+ ' + esc(n) + '</button>').join('') : ''
  next.querySelectorAll('[data-add]').forEach((b) => b.onclick = () => { chain.push(b.dataset.add); renderChain() })
}
/** Say what is missing and put the cursor there. */
function refuse(text, id) {
  $('f-error').textContent = text
  const f = id && $(id)
  if (!f) return
  if (f.closest('details')) f.closest('details').open = true
  f.setAttribute('aria-invalid', 'true')
  f.focus()
  f.addEventListener('input', () => { f.removeAttribute('aria-invalid'); $('f-error').textContent = '' }, { once: true })
}
/** Everything the form holds: what Start sends, and what a redraw puts back. */
function formValues() {
  const checker = checkerPick()
  return {
    agent: $('f-agent').value, model: modelSpec(),
    skill: $('f-skill-path').value.trim() || chain.join(',') || null,
    devCommand: $('f-dev').value.trim(), baseRef: $('f-base').value,
    startPaths: scope() === 'whole' ? [] : paths(),
    iterations: num('f-iter', 3), maxSurfaces: num('f-max', 3), timeoutMin: num('f-timeout', 8),
    judgeModel: $('f-judge').checked ? ($('f-judge-model').value.trim() || null) : null,
    sync: $('f-sync').checked, crawl: scope() === 'pages' && $('f-crawl').checked, steps: $('f-steps').checked,
    checkerModel: checker.model, checkerVia: checker.via, keepInvisible: $('f-invisible').checked,
    ignore: $('f-ignore').value.split('\n').map((x) => x.trim()).filter(Boolean),
  }
}
async function start() {
  const btn = $('f-start')
  $('f-error').textContent = ''
  const body = formValues()
  if (!body.devCommand) return refuse('Type the command that starts your app.', 'f-dev')
  if (scope() === 'pages' && !body.startPaths.length) return refuse('Pick at least one page.', 'f-paths')
  for (const [id, max, what] of [['f-max', 100, 'Screens'], ['f-iter', 5, 'Changes per screen'], ['f-timeout', 60, 'Minutes per change']]) if (num(id, 1) > max) return refuse(what + ': at most ' + max + '.', id)
  btn.disabled = true
  btn.textContent = 'Starting…'
  try {
    const { runId: id } = await post('/api/runs', body)
    if (meta) meta.active = id
    await loadRuns(); showRun(id)
  } catch (e) { refuse(e.message); btn.disabled = false; signIn() }
}

// ── Buttons over a run ─────────────────────────────────────────────────────
/** One press: the button says it is busy; a refusal is said in words beside it. */
async function press(id, busy, act) {
  const b = $(id), label = b.textContent
  b.disabled = true; b.textContent = busy; $('pressError').textContent = ''
  try { await act() } catch (e) { $('pressError').textContent = e.message } finally { b.disabled = false; b.textContent = label }
}
$('resumeBtn').onclick = () => press('resumeBtn', 'Resuming…', async () => { const id = runId; await post('/api/runs/' + id + '/resume'); if (meta) meta.active = id; await loadRuns(); await loadState() })
$('prBtn').onclick = () => press('prBtn', 'Sending it to GitHub…', async () => { await post('/api/runs/' + runId + '/pr'); await loadState() })
$('stopBtn').onclick = () => press('stopBtn', 'Stopping…', async () => { await post('/api/runs/' + runId + '/stop'); await loadState() })
/** The run's own settings, back in the form, with the cursor on the start command. */
$('changeBtn').onclick = () => {
  const o = (state && state.options) || {}
  openLauncher({ agent: o.agent, model: o.model, devCommand: o.devCommand, baseRef: state.baseRef, startPaths: o.startPaths || [], crawl: o.crawl, iterations: o.iterations, maxSurfaces: o.maxSurfaces, timeoutMin: o.agentTimeoutMs ? Math.round(o.agentTimeoutMs / 60000) : 8, steps: o.steps, skill: ((options && options.last) || {}).skill, checkerModel: o.checker ? o.checker.model : null, checkerVia: o.checker ? o.checker.via : undefined, keepInvisible: o.keepInvisible, ignore: o.ignore, judgeModel: o.judgeModel, sync: o.sync })
}
$('newBtn').onclick = () => openLauncher()

// ── Live events ────────────────────────────────────────────────────────────
let stateTimer = null
const es = new EventSource(q('/api/events'))
let lostTimer = null
es.onopen = () => { clearTimeout(lostTimer); lostTimer = null; if (!$('lost').hidden) { $('lost').hidden = true; loadState() } }
es.onerror = () => { lostTimer = lostTimer || setTimeout(() => { $('lost').textContent = 'The studio in your terminal has stopped, so this page no longer changes. Run mushi ux ui again in your project and open the new link; a run that was cut off can be resumed there.'; $('lost').hidden = false }, 4000) }
es.onmessage = (m) => {
  const e = JSON.parse(m.data)
  if (e.type === 'started') { if (meta) meta.active = e.runId; loadRuns(); return }
  if (e.type === 'log' && e.runId === runId) { const p = $('runlog'), end = p.scrollHeight - p.scrollTop - p.clientHeight < 40; p.append((p.textContent ? '\n' : '') + e.message); if (end) p.scrollTop = p.scrollHeight }
  if (e.type === 'agent') {
    const k = e.runId + ' ' + e.surface, lines = (agentLog[k] = agentLog[k] || [])
    lines.push(e.line)
    if (lines.length > 1500) lines.splice(0, 700)
    if (e.runId === runId) agentOut(e.surface)
  }
  if (e.type === 'sync' && e.runId === runId) loadState()
  if ((e.type === 'state' || e.type === 'phase') && e.runId === runId) { clearTimeout(stateTimer); stateTimer = setTimeout(() => { loadState(); if (e.type === 'phase') loadRuns() }, 150) }
}

;(async () => {
  meta = await api('/api/meta')
  $('repo').textContent = meta.repo
  await loadRuns()
  const want = new URLSearchParams(location.search).get('run') || meta.active || meta.initial
  if (want && runs.some((r) => r.runId === want)) showRun(want)
  else if (meta.launcher) openLauncher()
  else if (runs[0]) showRun(runs[0].runId)
  else { $('runview').hidden = false; renderRun() }
})().catch((e) => { $('lost').textContent = 'The studio did not answer: ' + e.message + '. Open the link printed in your terminal.'; $('lost').hidden = false })
</script></body></html>`
