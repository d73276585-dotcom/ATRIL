export const ATRIL_GROUP_NAV_CHANNEL_NAME = 'atril_group_nav';
export const ATRIL_GROUP_NAV_STORAGE_KEY = 'atril_group_nav_v1';
export const ATRIL_GROUP_NAV_ACK_STORAGE_KEY = 'atril_group_nav_ack_v1';
export const ATRIL_ACTIVE_TABS_STORAGE_KEY = 'atril_active_tabs_v1';

const ACTIVE_TAB_TTL_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 4_000;
const MAX_TRACKED_NONCES = 50;

export interface GroupNavOpenMessage {
  type: 'OPEN_GROUP';
  nonce: string;
  senderTabId: string;
  targetUrl: string;
  sharedParam: string;
  spreadsheetId?: string | null;
  ts: number;
}

export interface GroupNavAckMessage {
  type: 'OPEN_GROUP_ACK';
  nonce: string;
  receiverTabId: string;
  ts: number;
}

export type GroupNavMessage = GroupNavOpenMessage | GroupNavAckMessage;

interface ActiveTabEntry {
  tabId: string;
  lastSeen: number;
}

let inMemoryTabId: string | null = null;

function createUniqueId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID()}`;
    }
  } catch {
    // ignore
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Generates an in-memory per-window tab identifier so two open tabs never collide,
 * even if the browser duplicates sessionStorage across tabs.
 */
export function getCurrentTabId(): string {
  if (!inMemoryTabId) {
    inMemoryTabId = createUniqueId('tab');
  }
  return inMemoryTabId;
}

export function resetCurrentTabIdForTests(): void {
  inMemoryTabId = null;
}

export function isGroupNavStorageKey(key: string | null | undefined): boolean {
  return (
    key === ATRIL_GROUP_NAV_STORAGE_KEY ||
    key === ATRIL_GROUP_NAV_ACK_STORAGE_KEY ||
    key === ATRIL_ACTIVE_TABS_STORAGE_KEY
  );
}

function readActiveTabsMap(nowMs = Date.now()): Record<string, number> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(ATRIL_ACTIVE_TABS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, number> = {};
    for (const [tabId, ts] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof ts === 'number' && Number.isFinite(ts) && nowMs - ts <= ACTIVE_TAB_TTL_MS) {
        clean[tabId] = ts;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writeActiveTabsMap(map: Record<string, number>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(ATRIL_ACTIVE_TABS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function touchActiveTabHeartbeat(tabId = getCurrentTabId(), nowMs = Date.now()): void {
  const map = readActiveTabsMap(nowMs);
  map[tabId] = nowMs;
  writeActiveTabsMap(map);
}

export function unregisterActiveTab(tabId = getCurrentTabId()): void {
  const map = readActiveTabsMap(Date.now());
  if (!(tabId in map)) return;
  delete map[tabId];
  writeActiveTabsMap(map);
}

export function hasOtherActiveAtrilTab(
  currentTabId = getCurrentTabId(),
  nowMs = Date.now()
): ActiveTabEntry[] {
  const map = readActiveTabsMap(nowMs);
  return Object.entries(map)
    .filter(([tabId, lastSeen]) => tabId !== currentTabId && nowMs - lastSeen <= ACTIVE_TAB_TTL_MS)
    .map(([tabId, lastSeen]) => ({ tabId, lastSeen }));
}

function createBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(ATRIL_GROUP_NAV_CHANNEL_NAME);
  } catch {
    return null;
  }
}

export function parseGroupNavMessage(raw: unknown): GroupNavMessage | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  if (rec.type === 'OPEN_GROUP') {
    if (
      typeof rec.nonce === 'string' &&
      typeof rec.senderTabId === 'string' &&
      typeof rec.targetUrl === 'string' &&
      typeof rec.sharedParam === 'string'
    ) {
      return {
        type: 'OPEN_GROUP',
        nonce: rec.nonce,
        senderTabId: rec.senderTabId,
        targetUrl: rec.targetUrl,
        sharedParam: rec.sharedParam,
        spreadsheetId: typeof rec.spreadsheetId === 'string' ? rec.spreadsheetId : null,
        ts: typeof rec.ts === 'number' ? rec.ts : Date.now(),
      };
    }
  } else if (rec.type === 'OPEN_GROUP_ACK') {
    if (typeof rec.nonce === 'string' && typeof rec.receiverTabId === 'string') {
      return {
        type: 'OPEN_GROUP_ACK',
        nonce: rec.nonce,
        receiverTabId: rec.receiverTabId,
        ts: typeof rec.ts === 'number' ? rec.ts : Date.now(),
      };
    }
  }
  return null;
}

function postViaChannelAndStorage(
  channel: BroadcastChannel | null,
  storageKey: string,
  message: GroupNavMessage
): void {
  if (channel) {
    try {
      channel.postMessage(message);
    } catch {
      // ignore closed/unsupported BroadcastChannel
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(storageKey, JSON.stringify(message));
    } catch {
      // ignore storage errors
    }
  }
}

/**
 * Registers the current ATRIL tab as active and listens on BroadcastChannel('atril_group_nav')
 * + localStorage fallback so group links opened in new tabs load inside this existing tab.
 */
export function startGroupNavListener(
  onOpenGroup: (payload: {
    targetUrl: string;
    sharedParam: string;
    spreadsheetId?: string | null;
  }) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const myTabId = getCurrentTabId();
  const seenNonces = new Set<string>();
  const channel = createBroadcastChannel();

  touchActiveTabHeartbeat(myTabId);
  const heartbeatId = window.setInterval(() => {
    touchActiveTabHeartbeat(myTabId);
  }, HEARTBEAT_INTERVAL_MS);

  const rememberNonce = (nonce: string): boolean => {
    if (seenNonces.has(nonce)) return false;
    seenNonces.add(nonce);
    if (seenNonces.size > MAX_TRACKED_NONCES) {
      const oldest = seenNonces.values().next().value;
      if (oldest) seenNonces.delete(oldest);
    }
    return true;
  };

  const handleOpenMessage = (msg: GroupNavMessage | null) => {
    if (!msg || msg.type !== 'OPEN_GROUP') return;
    if (msg.senderTabId === myTabId) return;
    if (!rememberNonce(msg.nonce)) return;

    const ack: GroupNavAckMessage = {
      type: 'OPEN_GROUP_ACK',
      nonce: msg.nonce,
      receiverTabId: myTabId,
      ts: Date.now(),
    };
    postViaChannelAndStorage(channel, ATRIL_GROUP_NAV_ACK_STORAGE_KEY, ack);

    try {
      window.focus();
    } catch {
      // ignore focus blocks
    }
    onOpenGroup({
      targetUrl: msg.targetUrl,
      sharedParam: msg.sharedParam,
      spreadsheetId: msg.spreadsheetId,
    });
  };

  const onChannelMessage = (event: MessageEvent) => {
    handleOpenMessage(parseGroupNavMessage(event.data));
  };

  const onStorage = (event: StorageEvent) => {
    if (event.key !== ATRIL_GROUP_NAV_STORAGE_KEY || !event.newValue) return;
    handleOpenMessage(parseGroupNavMessage(event.newValue));
  };

  const onUnload = () => {
    unregisterActiveTab(myTabId);
  };

  channel?.addEventListener('message', onChannelMessage);
  window.addEventListener('storage', onStorage);
  window.addEventListener('pagehide', onUnload);
  window.addEventListener('beforeunload', onUnload);

  return () => {
    window.clearInterval(heartbeatId);
    channel?.removeEventListener('message', onChannelMessage);
    try {
      channel?.close();
    } catch {
      // ignore
    }
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pagehide', onUnload);
    window.removeEventListener('beforeunload', onUnload);
    unregisterActiveTab(myTabId);
  };
}

/**
 * Checks if another ATRIL tab is already open; if so, hands off the group link to it
 * via BroadcastChannel('atril_group_nav') + localStorage and waits briefly for ACK.
 */
export async function handoffGroupNavigationToExistingTab(params: {
  targetUrl: string;
  sharedParam: string;
  spreadsheetId?: string | null;
  waitMs?: number;
}): Promise<{ handedOff: boolean; receiverTabId?: string }> {
  if (typeof window === 'undefined') {
    return { handedOff: false };
  }

  const myTabId = getCurrentTabId();
  const otherTabs = hasOtherActiveAtrilTab(myTabId);
  const waitBudgetMs =
    params.waitMs ?? (otherTabs.length > 0 ? 450 : 180);

  const nonce = createUniqueId('nav');
  const channel = createBroadcastChannel();
  const openMsg: GroupNavOpenMessage = {
    type: 'OPEN_GROUP',
    nonce,
    senderTabId: myTabId,
    targetUrl: params.targetUrl,
    sharedParam: params.sharedParam,
    spreadsheetId: params.spreadsheetId ?? null,
    ts: Date.now(),
  };

  return await new Promise<{ handedOff: boolean; receiverTabId?: string }>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      channel?.removeEventListener('message', onChannelMsg);
      try {
        channel?.close();
      } catch {
        // ignore
      }
      window.removeEventListener('storage', onStorage);
    };

    const finish = (handedOff: boolean, receiverTabId?: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ handedOff, receiverTabId });
    };

    const handleAck = (msg: GroupNavMessage | null) => {
      if (!msg || msg.type !== 'OPEN_GROUP_ACK') return;
      if (msg.nonce !== nonce || msg.receiverTabId === myTabId) return;
      finish(true, msg.receiverTabId);
    };

    const onChannelMsg = (event: MessageEvent) => {
      handleAck(parseGroupNavMessage(event.data));
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== ATRIL_GROUP_NAV_ACK_STORAGE_KEY || !event.newValue) return;
      handleAck(parseGroupNavMessage(event.newValue));
    };

    channel?.addEventListener('message', onChannelMsg);
    window.addEventListener('storage', onStorage);
    timer = setTimeout(() => finish(false), waitBudgetMs);

    postViaChannelAndStorage(channel, ATRIL_GROUP_NAV_STORAGE_KEY, openMsg);
  });
}
