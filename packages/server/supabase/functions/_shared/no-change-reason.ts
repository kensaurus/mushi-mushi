const ASKS=/\?$|^(?:please |can you |could you )?(?:confirm|send|share|add|provide|attach|decide|choose|pick|tell|reproduce|check)\b/i
const REQ=/(?:^|[.!?]\s)request:\s*/i
const plain=(e:string|null|undefined)=>(e??'').replace(/^agent [^:]+:\s*/i,'').replace(/^.*?mushi verdict[:：\s*`]*(?:already_fixed|wrong_repo|not_actionable|needs_human)[*_`]*[.:]?\s*/i,'').replace(/\*\*/g,'').replace(/\s+/g,' ').trim()
const sentences=(t:string)=>t.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/).map(x=>x.trim()).filter(Boolean)

const asAsk=(s?:string)=>s&&!/^(none|null)\.?$/i.test(s)&&ASKS.test(s)?s:null

export function ownerRequest(error:string|null|undefined):string|null{const t=plain(error);if(!t)return null;const m=REQ.exec(t);return m?asAsk(sentences(t.slice(m.index+m[0].length).trim())[0]):asAsk(sentences(t).find(s=>!/^i (?:didn['’]t|did not) change|^i changed nothing|^i made no changes/i.test(s)&&ASKS.test(s)))}
export function notesWithoutRequest(error:string|null|undefined):string{const t=plain(error);const m=REQ.exec(t);if(!m)return t;const rest=t.slice(m.index+m[0].length).trim();const one=sentences(rest)[0];return one?rest.slice(one.length).trim():''}
