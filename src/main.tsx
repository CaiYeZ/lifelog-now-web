import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./service-worker.js', { scope: './' }).catch((error) => {
      console.error('Service Worker 注册失败', error);
    });
  });
}

createRoot(document.getElementById('root')!).render(<App />);
