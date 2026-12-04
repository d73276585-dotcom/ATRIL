import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import {initGlobalPWAInstallListeners} from './hooks/usePWAInstall.ts';
import './index.css';

initGlobalPWAInstallListeners();

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  try {
    const swRegistration = registerSW({
      immediate: true,
      onRegisteredSW: (_swUrl, registration) => {
        if (registration) {
          void registration.update().catch(() => {});
        }
      },
      onRegisterError: () => {
        // Ignore Service Worker registration failures offline or in restricted environments
      },
    }) as unknown;
    if (swRegistration && typeof (swRegistration as Promise<unknown>).catch === 'function') {
      void (swRegistration as Promise<unknown>).catch(() => {});
    }
  } catch {
    // Ignore unsupported Service Worker registration errors
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
