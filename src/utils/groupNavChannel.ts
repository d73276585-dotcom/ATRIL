export const ATRIL_SINGLE_TAB_CHANNEL_NAME = 'atril_single_tab';
export const ATRIL_ACTIVE_TAB_ID_KEY = 'atril_active_tab_id';
export const ATRIL_TAB_ID_SESSION_KEY = 'tabId';

export const ATRIL_GROUP_NAV_CHANNEL_NAME = 'atril_group_nav';
export const ATRIL_GROUP_NAV_STORAGE_KEY = 'atril_group_nav_v1';
export const ATRIL_GROUP_NAV_ACK_STORAGE_KEY = 'atril_group_nav_ack_v1';
export const ATRIL_ACTIVE_TABS_STORAGE_KEY = 'atril_active_tabs_v1';

const ACTIVE_TAB_TTL_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 4_000;
const MAX_TRACKED_NONCES = 50;

export interface SingleTabClaimMessage {
  type: 'CLAIM_ACTIVE_TAB';
  tabId: string;
  instanceId: string;
  ts: number;
}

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
let inMemoryInstanceId: string | null = null;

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
 * Reads or creates the per-tab ID stored in sessionStorage.tabId (preserving ID across same-tab reloads
 * while giving every new tab a distinct identifier).
 */
export function getOrCreateSessionTabId(): string {
  if (typeof sessionStorage !== 'undefined') {
    try {
      const existing = sessionStorage.getItem(ATRIL_TAB_ID_SESSION_KEY);
      if (existing && existing.trim()) {
        inMemoryTabId = existing;
        return existing;
      }
      const next = createUniqueId('tab');
      sessionStorage.setItem(ATRIL_TAB_ID_SESSION_KEY, next);
      inMemoryTabId = next;
      return next;
    } catch {
      // ignore storage errors
    }
  }
  if (!inMemoryTabId) {
    inMemoryTabId = createUniqueId('tab');
  }
  return inMemoryTabId;
}

function getCurrentInstanceId(): string {
  if (!inMemoryInstanceId) {
    inMemoryInstanceId = createUniqueId('inst');
  }
  return inMemoryInstanceId;
}

/**
 * Generates an in-memory per-window tab identifier so two open tabs never collide,
 * even if the browser duplicates sessionStorage across tabs.
 */
export function getCurrentTabId(): string {
  if (!inMemoryTabId) {
    inMemoryTabId = getOrCreateSessionTabId();
  }
  return inMemoryTabId;
}

export function resetCurrentTabIdForTests(): void {
  inMemoryTabId = null;
  inMemoryInstanceId = null;
}

export function isGroupNavStorageKey(key: string | null | undefined): boolean {
  return (
    key === ATRIL_ACTIVE_TAB_ID_KEY ||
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

function createSingleTabBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(ATRIL_SINGLE_TAB_CHANNEL_NAME);
  } catch {
    return null;
  }
}

export function parseSingleTabClaimMessage(raw: unknown): SingleTabClaimMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (
    rec.type === 'CLAIM_ACTIVE_TAB' &&
    typeof rec.tabId === 'string' &&
    rec.tabId.trim() &&
    typeof rec.instanceId === 'string'
  ) {
    return {
      type: 'CLAIM_ACTIVE_TAB',
      tabId: rec.tabId,
      instanceId: rec.instanceId,
      ts: typeof rec.ts === 'number' ? rec.ts : Date.now(),
    };
  }
  return null;
}

export function claimActiveTabLock(existingChannel?: BroadcastChannel | null): string {
  const myTabId = getOrCreateSessionTabId();
  const myInstanceId = getCurrentInstanceId();

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(ATRIL_ACTIVE_TAB_ID_KEY, myTabId);
    } catch {
      // ignore storage errors
    }
  }

  const msg: SingleTabClaimMessage = {
    type: 'CLAIM_ACTIVE_TAB',
    tabId: myTabId,
    instanceId: myInstanceId,
    ts: Date.now(),
  };

  const ch = existingChannel ?? createSingleTabBroadcastChannel();
  if (ch) {
    try {
      ch.postMessage(msg);
    } catch {
      // ignore
    }
    if (!existingChannel) {
      try {
        ch.close();
      } catch {
        // ignore
      }
    }
  }

  return myTabId;
}

export function isCurrentTabActiveLock(): boolean {
  if (typeof localStorage === 'undefined') return true;
  const myTabId = getOrCreateSessionTabId();
  try {
    const activeId = localStorage.getItem(ATRIL_ACTIVE_TAB_ID_KEY);
    return !activeId || activeId === myTabId;
  } catch {
    return true;
  }
}

/**
 * WhatsApp Web-style single-tab coordinator:
 * - Stores a per-tab identifier in `sessionStorage.tabId`
 * - Claims `localStorage.atril_active_tab_id` immediately on start and when reclaiming
 * - Broadcasts `CLAIM_ACTIVE_TAB` over `BroadcastChannel('atril_single_tab')`
 * - Notifies `onTakeover` immediately whenever another tab claims active control
 */
export function startSingleTabGuard(params: {
  onTakeover: (newActiveTabId: string) => void;
}): { claim: () => string; stop: () => void } {
  if (typeof window === 'undefined') {
    return {
      claim: () => getOrCreateSessionTabId(),
      stop: () => {},
    };
  }

  const myTabId = getOrCreateSessionTabId();
  const myInstanceId = getCurrentInstanceId();
  const channel = createSingleTabBroadcastChannel();

  const onChannelMessage = (event: MessageEvent) => {
    const msg = parseSingleTabClaimMessage(event.data);
    if (!msg) return;
    if (msg.tabId === myTabId && msg.instanceId === myInstanceId) return;
    params.onTakeover(msg.tabId);
  };

  const onStorage = (event: StorageEvent) => {
    if (event.key !== ATRIL_ACTIVE_TAB_ID_KEY || !event.newValue) return;
    if (event.newValue !== myTabId) {
      params.onTakeover(event.newValue);
    }
  };

  channel?.addEventListener('message', onChannelMessage);
  window.addEventListener('storage', onStorage);

  const claim = (): string => {
    return claimActiveTabLock(channel);
  };

  claim();

  const stop = () => {
    channel?.removeEventListener('message', onChannelMessage);
    try {
      channel?.close();
    } catch {
      // ignore
    }
    window.removeEventListener('storage', onStorage);
  };

  return { claim, stop };
}

