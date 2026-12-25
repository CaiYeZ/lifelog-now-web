import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // A page that was already controlled by an older worker should switch to
  // the newly activated build instead of continuing to run yesterday's JS.
  // Drafts and records are already persisted locally, so one reload is safe.
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloadingForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloadingForUpdate) return;
    reloadingForUpdate = true;
    window.location.reload();
  });
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('./service-worker.js', { scope: './' })
      .then((registration) => registration.update().catch(() => undefined))
      .catch((error) => {
        console.error('Service Worker 注册失败', error);
      });
  });
}

createRoot(document.getElementById('root')!).render(<App />);
