// Progressive Web App (PWA) installability helper.
// Captures Chrome/Edge's beforeinstallprompt so visitors can install Driving City as a standalone web app.
let deferredPrompt = null;
const listeners = new Set();

const notify = () => { for (const fn of listeners) { try { fn(); } catch {} } };

export function isStandalone() {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  } catch { return false; }
}

export function isSafariDesktopOrPad() {
  const ua = navigator.userAgent || '';
  return /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/i.test(ua);
}

export function pwaStatus() {
  if (isStandalone()) return 'installed';
  if (deferredPrompt) return 'prompt';
  if (isSafariDesktopOrPad()) return 'safari';
  return 'manual';
}

export function onPwaChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function promptInstall() {
  if (!deferredPrompt) return 'unavailable';
  const ev = deferredPrompt;
  deferredPrompt = null;
  notify();
  ev.prompt();
  try {
    const choice = await ev.userChoice;
    notify();
    return choice?.outcome || 'dismissed';
  } catch {
    return 'dismissed';
  }
}

export function initPwa() {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notify();
  });
  try {
    window.matchMedia('(display-mode: standalone)').addEventListener?.('change', notify);
  } catch {}
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }
}
