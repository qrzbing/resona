import catalog from '../../src/data/soundfontCatalog.json';

const WHITELIST = new Map(catalog.map((item) => [item.id, item]));

/**
 * Cloudflare Pages Function for GET/HEAD /api/soundfont-proxy?id=<catalogId>.
 * Streams whitelisted open-source SoundFonts directly from Cloudflare's edge
 * with zero buffering, solving browser CORS for OSUOSL / HuggingFace while
 * keeping dist/ lightweight.
 */
export async function onRequest(context) {
  const { request } = context;
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  const url = new URL(request.url);
  const id = url.searchParams.get('id') || '';
  const entry = WHITELIST.get(id);
  if (!entry) {
    return new Response('Unknown soundfont id', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  // From Cloudflare's global edge, prefer dedicated CDN asset first if present,
  // then official upstream (last item in mirrorUrls) before third-party mirrors.
  const rawList =
    Array.isArray(entry.mirrorUrls) && entry.mirrorUrls.length > 0
      ? entry.mirrorUrls
      : [entry.downloadUrl];
  const reversed = [...rawList].reverse();
  const urls = entry.cdnUrl
    ? [entry.cdnUrl, ...reversed.filter((u) => u !== entry.cdnUrl)]
    : reversed;

  let lastStatus = 502;
  for (const targetUrl of urls) {
    try {
      const upstream = await fetch(targetUrl, {
        method,
        redirect: 'follow',
        headers: { 'User-Agent': 'Resona-SoundFont-Proxy/1.0' },
      });
      if (upstream.ok) {
        const headers = new Headers({
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-SoundFont-Mirror': new URL(targetUrl).host,
        });
        const len = upstream.headers.get('content-length');
        if (len) headers.set('Content-Length', len);
        return new Response(method === 'HEAD' ? null : upstream.body, {
          status: 200,
          headers,
        });
      }
      lastStatus = upstream.status;
    } catch {
      lastStatus = 502;
    }
  }

  return new Response(`Upstream fetch failed (HTTP ${lastStatus})`, {
    status: lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
