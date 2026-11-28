// The Home hub Cameras tile: try enabled cameras in Settings order and use the first real still
// (a JPEG or PNG). Placeholders and errors are skipped. At most a few are tried, once, and we
// stop at the first success. Nothing is polled.
export const STILL_TRIES = 6;

export function stillUrl(id) {
  return `/api/camera/${encodeURIComponent(id)}`;
}

export function isStillResponse(res) {
  if (!res || !res.ok) return false;
  const type = String((res.headers && res.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase();
  return type === 'image/jpeg' || type === 'image/png';
}

async function dropBody(res) {
  if (!res) return;
  try {
    if (res.body && typeof res.body.cancel === 'function') await res.body.cancel();
    else if (typeof res.arrayBuffer === 'function') await res.arrayBuffer();
  } catch { /* already closed */ }
}

// -> { id, response, tried }  response is the successful fetch, or null if none worked
export async function firstCameraStill(ids, fetchImpl = fetch, limit = STILL_TRIES) {
  const tried = [];
  for (const id of (ids || []).slice(0, limit)) {
    if (!id) continue;
    tried.push(id);
    let res;
    try { res = await fetchImpl(stillUrl(id), { cache: 'no-store', credentials: 'same-origin' }); } catch { continue; }
    if (isStillResponse(res)) return { id, response: res, tried };
    await dropBody(res);
  }
  return { id: null, response: null, tried };
}
