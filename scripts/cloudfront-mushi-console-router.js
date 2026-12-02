/**
 * FILE: scripts/cloudfront-mushi-console-router.js
 * PURPOSE: CloudFront Function (viewer-request) for the console's own origin,
 *          https://mushi.kensaur.us (ADR 0091; distribution set up by
 *          scripts/aws-setup-console-origin.mjs).
 *
 * - Any host other than mushi.kensaur.us (the raw *.cloudfront.net name)
 *   gets a 301 to the same path on mushi.kensaur.us, so the console only ever
 *   runs on its one origin.
 * - A path with a file extension (assets, sw.js, version.json, icons) goes to
 *   S3 as is, so a missing asset stays a real error.
 * - Every other path is a console route: it is rewritten to /index.html and
 *   React Router renders it. SPA routing is done here and never with
 *   distribution-wide CustomErrorResponses, which run before edge functions.
 */

var CONSOLE_HOST = 'mushi.kensaur.us';

function serializeQuerystring(qs) {
  if (!qs) return '';
  if (typeof qs === 'string') return qs;
  var parts = [];
  for (var key in qs) {
    if (!Object.prototype.hasOwnProperty.call(qs, key)) continue;
    var entry = qs[key];
    if (!entry) continue;
    if (entry.multiValue && entry.multiValue.length) {
      for (var i = 0; i < entry.multiValue.length; i++) {
        parts.push(key + '=' + (entry.multiValue[i].value || ''));
      }
    } else {
      parts.push(key + '=' + (entry.value || ''));
    }
  }
  return parts.join('&');
}

function handler(event) {
  var request = event.request;
  var hostHeader = request.headers && request.headers.host;
  var host = hostHeader && hostHeader.value ? hostHeader.value.toLowerCase() : '';
  if (host && host !== CONSOLE_HOST) {
    var qs = serializeQuerystring(request.querystring);
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: {
        location: { value: 'https://' + CONSOLE_HOST + request.uri + (qs ? '?' + qs : '') },
        'cache-control': { value: 'public, max-age=3600' },
      },
    };
  }
  if (/\.[A-Za-z0-9]+$/.test(request.uri)) {
    return request;
  }
  request.uri = '/index.html';
  return request;
}
