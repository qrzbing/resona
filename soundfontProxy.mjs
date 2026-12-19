import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = path.join(__dirname, 'src/data/soundfontCatalog.json');

const SOUNDFONT_WHITELIST = new Map(
  JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8')).map((item) => [item.id, item]),
);

const MIRROR_CONNECT_TIMEOUT_MS = 10_000;

function getProxyUrl(targetUrl) {
  const isHttps = targetUrl.protocol === 'https:';
  const raw = isHttps
    ? process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY
    : process.env.http_proxy || process.env.HTTP_PROXY;
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed;
  } catch {
    // ignore invalid proxy URL
  }
  return null;
}

function requestUpstream(urlString, method, signal, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }

    const target = new URL(urlString);
    const isHttps = target.protocol === 'https:';
    const proxy = getProxyUrl(target);
    const headers = { 'User-Agent': 'Resona-SoundFont-Proxy/1.0' };
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      reject(err);
    };

    const succeed = (upstreamRes) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      resolve(upstreamRes);
    };

    let activeReq = null;
    let activeSocket = null;

    const timeoutId = setTimeout(() => {
      activeReq?.destroy();
      activeSocket?.destroy();
      fail(new Error(`Mirror timed out after ${MIRROR_CONNECT_TIMEOUT_MS}ms`));
    }, MIRROR_CONNECT_TIMEOUT_MS);

    const handleResponse = (upstreamRes) => {
      const code = upstreamRes.statusCode || 0;
      const loc = upstreamRes.headers.location;
      if (code >= 300 && code < 400 && loc && redirectsLeft > 0) {
        upstreamRes.resume();
        clearTimeout(timeoutId);
        const nextUrl = new URL(loc, target).toString();
        requestUpstream(nextUrl, method, signal, redirectsLeft - 1).then(succeed, fail);
        return;
      }
      succeed(upstreamRes);
    };

    const attachAbort = (reqObj, socket) => {
      activeReq = reqObj;
      activeSocket = socket;
      const onAbort = () => {
        reqObj?.destroy();
        socket?.destroy();
        fail(new Error('Aborted'));
      };
      if (signal.aborted) {
        onAbort();
        return () => {};
      }
      signal.addEventListener('abort', onAbort, { once: true });
      return () => signal.removeEventListener('abort', onAbort);
    };

    if (proxy && isHttps) {
      const targetHost = `${target.hostname}:${target.port || 443}`;
      const connectReq = http.request({
        host: proxy.hostname,
        port: Number(proxy.port) || 80,
        method: 'CONNECT',
        path: targetHost,
        headers: { Host: targetHost },
      });
      const detachConnect = attachAbort(connectReq, null);

      connectReq.on('connect', (connectRes, socket) => {
        detachConnect();
        if (connectRes.statusCode !== 200) {
          socket.destroy();
          fail(new Error(`Proxy CONNECT failed: ${connectRes.statusCode}`));
          return;
        }
        const reqObj = https.request(
          {
            host: target.hostname,
            port: Number(target.port) || 443,
            servername: target.hostname,
            method,
            path: `${target.pathname}${target.search}`,
            headers,
            socket,
            agent: false,
          },
          (upstreamRes) => {
            detachReq();
            handleResponse(upstreamRes);
          },
        );
        const detachReq = attachAbort(reqObj, socket);
        reqObj.on('error', (err) => {
          detachReq();
          fail(err);
        });
        reqObj.end();
      });

      connectReq.on('error', (err) => {
        detachConnect();
        fail(err);
      });
      connectReq.end();
      return;
    }

    const client = isHttps ? https : http;
    const reqObj = client.request(
      proxy
        ? {
            host: proxy.hostname,
            port: Number(proxy.port) || 80,
            method,
            path: urlString,
            headers: { ...headers, Host: target.host },
          }
        : {
            protocol: target.protocol,
            hostname: target.hostname,
            port: target.port || undefined,
            method,
            path: `${target.pathname}${target.search}`,
            headers,
          },
      (upstreamRes) => {
        detach();
        handleResponse(upstreamRes);
      },
    );
    const detach = attachAbort(reqObj, null);
    reqObj.on('error', (err) => {
      detach();
      fail(err);
    });
    reqObj.end();
  });
}

async function openFirstHealthyMirror(urls, method, signal) {
  let lastErr = null;
  let lastStatus = 502;
  for (const url of urls) {
    if (signal.aborted) throw new Error('Aborted');
    try {
      const upstreamRes = await requestUpstream(url, method, signal);
      const code = upstreamRes.statusCode || 502;
      if (code >= 200 && code < 300) {
        return { upstreamRes, mirrorHost: new URL(url).host };
      }
      lastStatus = code;
      upstreamRes.resume();
      console.warn(`[soundfont-proxy] Mirror ${new URL(url).host} returned HTTP ${code}, trying next`);
    } catch (err) {
      if (signal.aborted) throw err;
      lastErr = err;
      console.warn(`[soundfont-proxy] Mirror ${new URL(url).host} failed: ${err?.message || err}`);
    }
  }
  const err = new Error(lastErr?.message || `All mirrors failed (last HTTP ${lastStatus})`);
  err.statusCode = lastErr ? 502 : lastStatus;
  throw err;
}

/**
 * Strictly-whitelisted streaming proxy for curated open-source piano SoundFonts.
 * Tries mainland-China-accessible mirrors first with automatic failover to upstream,
 * without bundling large binaries or writing anything to server disk.
 */
export function handleSoundFontProxy(req, res) {
  let id = '';
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    id = parsed.searchParams.get('id') || '';
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const entry = SOUNDFONT_WHITELIST.get(id);
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Unknown soundfont id');
    return;
  }

  const rawUrls =
    Array.isArray(entry.mirrorUrls) && entry.mirrorUrls.length > 0
      ? entry.mirrorUrls
      : [entry.downloadUrl];
  const urls = entry.cdnUrl
    ? [entry.cdnUrl, ...rawUrls.filter((u) => u !== entry.cdnUrl)]
    : rawUrls;

  const controller = new AbortController();
  const method = req.method === 'HEAD' ? 'HEAD' : 'GET';
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  openFirstHealthyMirror(urls, method, controller.signal)
    .then(({ upstreamRes, mirrorHost }) => {
      const headers = {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-SoundFont-Mirror': mirrorHost,
      };
      const len = upstreamRes.headers['content-length'];
      if (len) headers['Content-Length'] = len;
      res.writeHead(200, headers);
      if (method === 'HEAD') {
        upstreamRes.resume();
        res.end();
        return;
      }
      res.on('close', () => {
        if (!res.writableEnded) upstreamRes.destroy();
      });
      upstreamRes.on('error', () => {
        if (!res.writableEnded) res.destroy();
      });
      upstreamRes.pipe(res);
    })
    .catch((err) => {
      if (controller.signal.aborted || res.headersSent) return;
      console.error(`[soundfont-proxy] All mirrors failed for ${id}:`, err?.message || err);
      res.writeHead(err?.statusCode || 502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Upstream fetch failed');
    });
}
