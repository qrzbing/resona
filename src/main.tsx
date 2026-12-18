import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import './styles/tokens.css';
import './styles/app.css';
import { App } from './App';

// Polyfill Promise.withResolvers for older mobile Chromium / Safari (< 119 / < 17.4)
const promiseCtor = Promise as unknown as { withResolvers?: () => unknown };
if (typeof promiseCtor.withResolvers !== 'function') {
  promiseCtor.withResolvers = function <T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}

function reportClientError(kind: string, detail: string) {
  try {
    fetch('./__diag', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind,
        detail,
        ua: navigator.userAgent,
        secure: window.isSecureContext,
        url: location.href,
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // ignore
  }
}

window.addEventListener('error', (ev) => {
  reportClientError('error', `${ev.message} @ ${ev.filename}:${ev.lineno}:${ev.colno}`);
});

window.addEventListener('unhandledrejection', (ev) => {
  const reason = ev.reason instanceof Error ? `${ev.reason.message}\n${ev.reason.stack ?? ''}` : String(ev.reason);
  reportClientError('unhandledrejection', reason);
});

if (window.isSecureContext) {
  registerSW({ immediate: true });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
