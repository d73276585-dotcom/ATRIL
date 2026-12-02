import { useEffect, useState } from 'react';

export const ATRIL_PWA_INSTALLED_KEY = 'atril_pwa_installed';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

declare global {
  interface Window {
    __atrilDeferredInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

let globalDeferredPrompt: BeforeInstallPromptEvent | null = null;
let globalInstalledFlag = false;
let globalListenersAttached = false;
const pwaStateSubscribers = new Set<() => void>();

function notifyPwaSubscribers() {
  for (const listener of pwaStateSubscribers) {
    try {
      listener();
    } catch {
      // ignore subscriber failure
    }
  }
}

export function readPersistedPwaInstalled(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(ATRIL_PWA_INSTALLED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function persistPwaInstalled(): void {
  globalInstalledFlag = true;
  globalDeferredPrompt = null;
  if (typeof window !== 'undefined') {
    window.__atrilDeferredInstallPrompt = null;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(ATRIL_PWA_INSTALLED_KEY, 'true');
    } catch {
      // ignore storage failure
    }
  }
}

export function isAppleMobileDevice(userAgent: string): boolean {
  return /iphone|ipad|ipod/i.test(userAgent);
}

export function isStandaloneDisplayMode(
  matchMediaStandalone: boolean,
  navigatorStandalone?: boolean
): boolean {
  return Boolean(matchMediaStandalone || navigatorStandalone === true);
}

export function isMobileOrTabletDevice(params?: {
  userAgent?: string;
  maxTouchPoints?: number;
  userAgentDataMobile?: boolean;
  hasCoarsePointer?: boolean;
  viewportWidth?: number;
}): boolean {
  const ua = (
    params?.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '')
  ).toLowerCase();
  const maxTouchPoints =
    params?.maxTouchPoints ??
    (typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0);
  const uaDataMobile =
    params?.userAgentDataMobile ??
    (typeof navigator !== 'undefined'
      ? (navigator as Navigator & { userAgentData?: { mobile?: boolean } })
          .userAgentData?.mobile
      : undefined);
  const hasCoarsePointer =
    params?.hasCoarsePointer ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches ||
        window.matchMedia('(any-pointer: coarse)').matches
      : false);
  const viewportWidth =
    params?.viewportWidth ??
    (typeof window !== 'undefined' ? window.innerWidth : 1280);

  if (uaDataMobile === true) return true;
  if (isAppleMobileDevice(ua)) return true;
  if (/macintosh/i.test(ua) && maxTouchPoints > 1) return true;
  if (
    /android|webos|blackberry|iemobile|opera mini|mobile|tablet|ipad|kindle|silk/i.test(
      ua
    )
  ) {
    return true;
  }
  if (hasCoarsePointer && maxTouchPoints > 0 && viewportWidth <= 1024) {
    return true;
  }
  return false;
}

export function checkIsPwaInstalled(): boolean {
  if (globalInstalledFlag || readPersistedPwaInstalled()) {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  const matchMediaStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const navStandalone = (
    window.navigator as unknown as { standalone?: boolean }
  ).standalone;
  if (isStandaloneDisplayMode(matchMediaStandalone, navStandalone)) {
    persistPwaInstalled();
    return true;
  }
  return false;
}

export function getGlobalDeferredInstallPrompt(): BeforeInstallPromptEvent | null {
  if (globalDeferredPrompt) return globalDeferredPrompt;
  if (typeof window !== 'undefined' && window.__atrilDeferredInstallPrompt) {
    globalDeferredPrompt = window.__atrilDeferredInstallPrompt;
    return globalDeferredPrompt;
  }
  return null;
}

/**
 * Attaches global window listeners for `beforeinstallprompt` and `appinstalled`
 * once at application startup so events fired before Hub mounts are never lost.
 */
export function initGlobalPWAInstallListeners(): void {
  if (typeof window === 'undefined' || globalListenersAttached) return;
  globalListenersAttached = true;

  if (window.__atrilDeferredInstallPrompt) {
    globalDeferredPrompt = window.__atrilDeferredInstallPrompt;
  }
  if (checkIsPwaInstalled()) {
    globalInstalledFlag = true;
  }

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    if (checkIsPwaInstalled()) {
      globalDeferredPrompt = null;
      window.__atrilDeferredInstallPrompt = null;
      notifyPwaSubscribers();
      return;
    }
    const promptEvent = e as BeforeInstallPromptEvent;
    globalDeferredPrompt = promptEvent;
    window.__atrilDeferredInstallPrompt = promptEvent;
    notifyPwaSubscribers();
  });

  window.addEventListener('appinstalled', () => {
    persistPwaInstalled();
    notifyPwaSubscribers();
  });

  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === ATRIL_PWA_INSTALLED_KEY && e.newValue === 'true') {
      persistPwaInstalled();
      notifyPwaSubscribers();
    }
  });
}

export function resetPWAInstallStateForTests(): void {
  globalDeferredPrompt = null;
  globalInstalledFlag = false;
  globalListenersAttached = false;
  pwaStateSubscribers.clear();
  if (typeof window !== 'undefined') {
    window.__atrilDeferredInstallPrompt = null;
  }
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(() => getGlobalDeferredInstallPrompt());
  const [isInstalled, setIsInstalled] = useState<boolean>(() =>
    checkIsPwaInstalled()
  );
  const [isIOS, setIsIOS] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? isAppleMobileDevice(window.navigator.userAgent || '')
      : false
  );
  const [isMobileOrTablet, setIsMobileOrTablet] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isMobileOrTabletDevice() : false
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    initGlobalPWAInstallListeners();

    const syncFromGlobal = () => {
      const installed = checkIsPwaInstalled();
      setIsInstalled(installed);
      setDeferredPrompt(installed ? null : getGlobalDeferredInstallPrompt());
      setIsIOS(isAppleMobileDevice(window.navigator.userAgent || ''));
      setIsMobileOrTablet(isMobileOrTabletDevice());
    };

    syncFromGlobal();
    pwaStateSubscribers.add(syncFromGlobal);

    const mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(display-mode: standalone)')
        : null;
    const handleDisplayModeChange = () => syncFromGlobal();
    const handleResize = () => setIsMobileOrTablet(isMobileOrTabletDevice());

    mediaQuery?.addEventListener?.('change', handleDisplayModeChange);
    window.addEventListener('resize', handleResize);

    return () => {
      pwaStateSubscribers.delete(syncFromGlobal);
      mediaQuery?.removeEventListener?.('change', handleDisplayModeChange);
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  const install = async (): Promise<boolean> => {
    const promptEvent = deferredPrompt ?? getGlobalDeferredInstallPrompt();
    if (!promptEvent) return false;
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === 'accepted') {
      persistPwaInstalled();
      setIsInstalled(true);
      setDeferredPrompt(null);
      notifyPwaSubscribers();
      return true;
    }
    globalDeferredPrompt = null;
    if (typeof window !== 'undefined') {
      window.__atrilDeferredInstallPrompt = null;
    }
    setDeferredPrompt(null);
    return false;
  };

  return {
    isInstallable: !isInstalled && isMobileOrTablet && Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    isMobileOrTablet,
    install,
  };
}
