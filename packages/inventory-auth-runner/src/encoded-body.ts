/**
 * FILE: packages/inventory-auth-runner/src/encoded-body.ts (copy of packages/core/src/encoded-body.ts)
 * PURPOSE: Send a JSON body once more, as base64 in one field, when the plain
 *          one is not accepted on the way to the API (ADR 0155). Same address,
 *          same key; the server decodes it before every check it makes
 *          (packages/server/supabase/functions/_shared/encoded-body.ts).
 *
 * This is the runner's copy, which exports only what the runner uses;
 * encoded-body.test.ts holds the two together.
 */

const ENCODED_BODY_FIELD = 'mushiBase64';
const ENCODED_BODY_TYPE = 'application/json; encoded=base64';

/** React Native before 0.74 has neither: there a refused body can't be encoded and stays refused. */
const canEncode = () => typeof btoa === 'function' && typeof TextEncoder === 'function';

/** Said in place of a credentials hint when neither form was accepted. */
export const REFUSED_BY_HOST = 'not accepted on the way to Mushi Mushi (HTTP 403). Your key is not the problem.';

function encodeBody(json: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(json)) bin += String.fromCharCode(b);
  return `{"${ENCODED_BODY_FIELD}":"${btoa(bin)}"}`;
}

/** A 403 that is not JSON is not from the API: its own answers always are JSON. */
export function refusedByHost(res: Response): boolean {
  return res.status === 403 && !/json/i.test(res.headers.get('content-type') ?? '');
}

/**
 * These answers to an encoded body say nothing about the report: a server too
 * old to know the form gives them too. So they never end it.
 */
const notUnderstood = (res: Response) => [400, 413, 415, 422].includes(res.status);

/** The APIs that said they read the form. Only a yes is kept: a server can be updated. */
const readers = new Set<string>();

/**
 * Asked before anything but a report is sent encoded. A server too old for the
 * form sees an object with an unknown field, and some of its routes then act
 * without what the caller sent. As a report it refuses such an object.
 */
async function readsEncoded(url: string, signal: RequestInit['signal'], doFetch: typeof fetch): Promise<boolean> {
  const path = url.split('?')[0]!;
  const api = path.slice(0, path.lastIndexOf('/v1/'));
  if (readers.has(api)) return true;
  try {
    const health = (await (await doFetch(`${api}/health`, { signal })).json()) as { encoded_body?: unknown };
    if (health.encoded_body !== true) return false;
  } catch {
    return false;
  }
  readers.add(api);
  return true;
}

/**
 * fetch for a JSON body: one that is refused on the way is sent once more, encoded.
 * Check the answer with refusedByHost(): still true means it did not get through.
 * A page can't read such a refusal (it has no CORS headers): fetch rejects
 * there as if the connection failed, so a page sends the second form then too.
 * A server that does not understand the second form changes nothing: the caller
 * gets the first answer, or the first error. Only for a body that may safely
 * arrive twice.
 */
export async function sendJson(
  url: string,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> },
  doFetch: typeof fetch = fetch,
): Promise<Response> {
  const { body } = init;
  let res: Response | undefined;
  let lost: unknown;
  try {
    res = await doFetch(url, init);
  } catch (err) {
    if (typeof body !== 'string' || (globalThis as { document?: unknown }).document === undefined || !(err instanceof TypeError)) throw err;
    lost = err;
  }
  if (res && (typeof body !== 'string' || !refusedByHost(res) || !canEncode())) return res;
  const isReport = url.endsWith('/v1/reports');
  if (isReport || (await readsEncoded(url, init.signal, doFetch))) {
    const second = await doFetch(url, { ...init, headers: { ...init.headers, 'Content-Type': ENCODED_BODY_TYPE }, body: encodeBody(body as string) });
    if (!isReport || !notUnderstood(second)) return second;
  }
  if (res) return res;
  throw lost;
}
