import { useCallback, useEffect, useRef, useState } from 'react';
import {
  consumeRedirectAuthResult,
  getAccessToken,
  getCurrentAuthUser,
  getSilentDriveRenewalState,
  googleSignIn,
  initAuth,
  invalidateAccessToken,
  logoutGoogle,
  validateAndRefreshDriveToken,
  waitForAuthReady,
  type User,
} from './services/firebaseAuth';
import {
  buildGroupInviteUrl,
  fetchRemoteSupportConfig,
  verifyLicenseViaAppsScript,
} from './services/googleSheetsPublic';
import {
  isGroupNavStorageKey,
  startSingleTabGuard,
} from './utils/groupNavChannel';
import {
  getCachedSupportPhone,
  SUPPORT_PHONE_STORAGE_KEY,
} from './utils/supportConfig';
import {
  buildDriveFileViewUrl,
  checkOwnerDriveFileStatus,
  checkPublicDriveFileStatus,
  clearLocalDriveAttendanceStateForFolder,
  enableGroupLinkSharing,
  ensureGroupAttendanceFolder,
  findOrCreateGroupSpreadsheet,
  findOrCreatePersonalSpreadsheet,
  getSheetsRateLimitState,
  GoogleWorkspaceError,
  grantAnyoneWriterPermission,
  invalidateSpreadsheetCache,
  isGroupDeletedError,
  listGroupAttendanceFolderEntries,
  listSpreadsheetPermissions,
  listUserGroupSpreadsheets,
  loadGroupAccessFromSheet,
  loadPublicGroupSpreadsheet,
  loadSpreadsheetSnapshot,
  registerGuestDriveAttendance,
  saveSpreadsheetSnapshot,
  trashDriveSpreadsheet,
  type DriveSheetSummary,
} from './services/googleWorkspace';
import {
  addPendingTrashGroupId,
  clearActivationRecord,
  clearLocalTabDriveTokenCache,
  getBoundGoogleAccount,
  getOrCreateDeviceIdentity,
  getPendingSyncGroupIds,
  getStoredDriveUserEmail,
  hasPendingCloudSync,
  hydrateStorageFromIdb,
  isDriveLinkedFlag,
  isGroupJoinedOnDevice,
  loadBoundGoogleAccount,
  loadCachedDriveTokenAsync,
  loadGroupCache,
  loadJoinedGroups,
  loadMemberDisplayName,
  loadOwnedGroupsCache,
  loadPendingTrashGroupIds,
  loadPendingTrashGroupMeta,
  loadPersonalCache,
  loadSavedActivation,
  loadSavedActivationAsync,
  markGroupJoinedOnDevice,
  refreshWorkspaceCacheFromLocalStorage,
  removeGroupCache,
  removeJoinedGroup,
  removePendingTrashGroupId,
  saveActivationRecord,
  saveBoundGoogleAccount,
  saveGroupCache,
  saveJoinedGroup,
  saveLastRequestCode,
  saveMemberDisplayName,
  saveOwnedGroupsCache,
  savePersonalCache,
  setDriveLinkedFlag,
  syncWorkspaceCacheFromStorageKey,
  WORKSPACE_STORAGE_KEYS,
} from './utils/deviceStorage';
import {
  exitAppFullscreen,
  isDocumentFullscreen,
  requestAppFullscreen,
} from './utils/fullscreen';
import {
  areAtrilHistoryPayloadsEquivalent,
  buildAtrilHistoryState,
  buildHistorySeedTrail,
  isAtrilHistoryState,
  shouldReplaceHistoryEntry,
  type AtrilHistoryPayload,
  type AtrilHistoryState,
  type AtrilModalName,
} from './utils/historyNavigation';
import {
  clearLastNavigation,
  loadLastNavigation,
  saveLastNavigation,
} from './utils/userPreferences';
import {
  buildCleanSameTabUrl,
  checkGroupJoinRequestStatus,
  checkGroupMemberAccess,
  clearWorkspaceSingersLocalStorage,
  dedupeGroupSummaries,
  deriveDeviceCode,
  excludeOwnedFromJoinedGroups,
  excludeOwnerEntriesFromJoinedDevices,
  extractShareGroupPayload,
  findMatchingGroupByNameOrId,
  findOwnedGroupForSharedLink,
  formatGroupDisplayName,
  formatShortPersonName,
  getFriendlyDeviceLabel,
  getGlobalSingerStorageKey,
  getLockedAccountMessage,
  isLocalPendingGroupId,
  isUserOwnerOfGroup,
  mergeJoinedDeviceLists,
  normalizeActivationCode,
  partitionGroupAccessEntries,
  removeSingerFromWorkspaceLocalStorage,
  resolveGuestDisplayLabel,
  upsertJoinedDeviceEntry,
  verifyDeviceCodeForAccountAndDevice,
} from './utils/activation';
import { areSnapshotsEqual, reconcileAtrilSnapshots } from './utils/syncReconcile';
import {
  getNextSongCorrelativeMeta,
  removeSingerFromWorkspaceSnapshot,
  sortSongsCorrelative,
} from './utils/correlativeOrder';
import {
  cloneDefaultRepertoires,
  DEFAULT_RITMOS_ORDER,
  SEED_SONGS,
} from './data/seedRepertoire';
import type {
  AtrilDeletedSongBackup,
  AtrilRepertoireSnapshot,
  BoundGoogleAccount,
  ConfirmDialogState,
  GroupAccessConfig,
  GroupDeviceEntry,
  RepertoriosMap,
  SavedJoinedGroup,
  Song,
  WorkspaceSession,
} from './types/repertoire';
import { ActivationScreen } from './components/ActivationScreen';
import { GoogleConnectScreen } from './components/GoogleConnectScreen';
import { ModeHubScreen } from './components/ModeHubScreen';
import {
  AtrilWorkspace,
  type ExternalWorkspaceNavCommand,
  type WorkspaceNavigationState,
} from './components/AtrilWorkspace';
import { ShareGroupModal } from './components/ShareGroupModal';
import { PendingGroupApprovalScreen } from './components/PendingGroupApprovalScreen';
import { ImportFromPersonalModal } from './components/ImportFromPersonalModal';
import { LicenseInfoModal } from './components/LicenseInfoModal';
import { PrivacyPolicyModal } from './components/PrivacyPolicyModal';
import { TrashAndSummaryModal } from './components/TrashAndSummaryModal';
import { ConfirmActionDialog } from './components/ConfirmActionDialog';
import { AtrilBrandIcon } from './components/AtrilBrandIcon';

type AppStage =
  | 'loading'
  | 'activation'
  | 'google-connect'
  | 'pending-approval'
  | 'hub'
  | 'workspace';

const DEFAULT_GROUP_ACCESS: GroupAccessConfig = {
  restrictedToMembers: false,
  members: [],
  blockedEmails: [],
  joinedDevices: [],
  approvedDevices: [],
  blockedDevices: [],
};

const JOIN_AUTO_RETRY_DELAYS_MS = [1_500, 3_000, 5_000] as const;

async function loadPublicGroupWithAutoRetry(
  groupId: string,
  options?: {
    forceRefresh?: boolean;
    preferPublicFirst?: boolean;
    clearErrorHalt?: boolean;
    onRetry?: (attempt: number, totalRetries: number) => void;
    isCancelled?: () => boolean;
  }
) {
  let lastError: unknown;
  for (let attempt = 0; attempt <= JOIN_AUTO_RETRY_DELAYS_MS.length; attempt++) {
    if (options?.isCancelled?.()) {
      throw new Error('Operación cancelada.');
    }
    try {
      return await loadPublicGroupSpreadsheet(groupId, null, {
        forceRefresh: options?.forceRefresh ?? true,
        preferPublicFirst: options?.preferPublicFirst ?? true,
        clearErrorHalt: options?.clearErrorHalt ?? true,
      });
    } catch (err) {
      lastError = err;
      if (isGroupDeletedError(err)) {
        throw err;
      }
      if (attempt >= JOIN_AUTO_RETRY_DELAYS_MS.length) {
        throw err;
      }
      const delayMs = JOIN_AUTO_RETRY_DELAYS_MS[attempt];
      options?.onRetry?.(attempt + 1, JOIN_AUTO_RETRY_DELAYS_MS.length);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

function cleanGroupTitle(rawTitle: string): string {
  return formatGroupDisplayName(rawTitle);
}

function getCacheLastSyncedAt(
  rec:
    | {
        lastSyncedAt?: string;
        updatedAt?: string;
        pendingSync?: boolean;
        spreadsheetId?: string | null;
      }
    | null
    | undefined
): string | null {
  if (!rec) return null;
  if (rec.lastSyncedAt) return rec.lastSyncedAt;
  if (!rec.pendingSync && rec.spreadsheetId && !isLocalPendingGroupId(rec.spreadsheetId)) {
    return rec.updatedAt || null;
  }
  return null;
}

export default function App() {
  const [stage, setStage] = useState<AppStage>('loading');
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('acordecloud_theme') !== 'light';
    } catch {
      return true;
    }
  });
  const [isOnline, setIsOnline] = useState<boolean>(() => {
    return typeof navigator !== 'undefined' ? navigator.onLine : true;
  });

  // Device activation state
  const [deviceId, setDeviceId] = useState('');
  const [generatedCode, setGeneratedCode] = useState('');
  const [pendingEmail, setPendingEmail] = useState('');
  const [isActivated, setIsActivated] = useState<boolean>(() =>
    Boolean(loadSavedActivation()?.activated)
  );
  const [supportPhone, setSupportPhone] = useState<string>(() =>
    getCachedSupportPhone().digits
  );
  const [activationNotice, setActivationNotice] = useState<string | null>(null);

  // Google Auth + permanent account binding per device (token kept strictly in memory via firebaseAuth.ts)
  const [boundAccount, setBoundAccount] = useState<BoundGoogleAccount | null>(() =>
    getBoundGoogleAccount()
  );
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isAuthBusy, setIsAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const pendingSharedGroupRef = useRef<string | null>(null);
  const [hasPendingSharedGroup, setHasPendingSharedGroup] = useState(false);
  const [pendingSharedGroupTitle, setPendingSharedGroupTitle] = useState<string | null>(null);
  const setPendingSharedGroupLink = useCallback((link: string | null) => {
    const clean = link ? link.trim() || null : null;
    pendingSharedGroupRef.current = clean;
    setHasPendingSharedGroup(Boolean(clean));
    if (!clean) {
      setPendingSharedGroupTitle(null);
      return;
    }
    const payloadTitle = cleanGroupTitle(extractShareGroupPayload(clean)?.groupName || '');
    setPendingSharedGroupTitle(payloadTitle || null);
  }, []);
  const deviceConflictRef = useRef(false);

  // Hub & Workspace state (cached offline-first)
  const [existingGroups, setExistingGroups] = useState<DriveSheetSummary[]>(() =>
    loadOwnedGroupsCache()
  );
  const [joinedGroups, setJoinedGroups] = useState<SavedJoinedGroup[]>(() =>
    loadJoinedGroups()
  );
  const [hubError, setHubError] = useState<string | null>(null);
  const [needsGoogleReconnect, setNeedsGoogleReconnect] = useState(false);
  const [workspaceSyncNotice, setWorkspaceSyncNotice] = useState<{
    message: string;
    needsReconnect?: boolean;
  } | null>(null);
  const [isLoadingWorkspace, setIsLoadingWorkspace] = useState(false);

  const [session, setSession] = useState<WorkspaceSession | null>(null);
  const [songs, setSongs] = useState<Song[]>(SEED_SONGS);
  const [repertorios, setRepertorios] = useState<RepertoriosMap>(() =>
    cloneDefaultRepertoires()
  );
  const [ritmosOrder, setRitmosOrder] = useState<string[]>([...DEFAULT_RITMOS_ORDER]);
  const [groupAccess, setGroupAccess] = useState<GroupAccessConfig>(DEFAULT_GROUP_ACCESS);
  const groupAccessGroupIdRef = useRef<string | null>(null);
  const [trash, setTrash] = useState<AtrilDeletedSongBackup[]>([]);
  const [lastDriveSyncAt, setLastDriveSyncAt] = useState<string | null>(null);
  const [joinedDevices, setJoinedDevices] = useState<GroupDeviceEntry[]>([]);
  const [blockedDevices, setBlockedDevices] = useState<GroupDeviceEntry[]>([]);
  const [pendingApprovalGroup, setPendingApprovalGroup] = useState<{
    spreadsheetId: string;
    groupName: string;
    inviteLink: string;
    attendanceFolderId?: string | null;
  } | null>(null);
  const [pendingApprovalError, setPendingApprovalError] = useState<string | null>(null);
  const [isCheckingPendingApproval, setIsCheckingPendingApproval] = useState(false);
  const [isAutoSyncingPendingApproval, setIsAutoSyncingPendingApproval] = useState(false);
  const isAutoSyncingPendingApprovalRef = useRef(false);
  isAutoSyncingPendingApprovalRef.current = isAutoSyncingPendingApproval;
  const [joinSyncStatusText, setJoinSyncStatusText] = useState<string | null>(null);
  const pendingApprovalAutoRetryCountRef = useRef(0);
  const pendingApprovalRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingApprovalGroupRef = useRef<{
    spreadsheetId: string;
    groupName: string;
    inviteLink: string;
    attendanceFolderId?: string | null;
  } | null>(null);
  pendingApprovalGroupRef.current = pendingApprovalGroup;
  const [isSyncing, setIsSyncing] = useState(false);
  const syncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSyncCountRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPendingSnapshotRef = useRef<{
    session: WorkspaceSession;
    snapshot: AtrilRepertoireSnapshot;
    deletedSongBackup?: Song;
  } | null>(null);
  const activeWorkspaceKeyRef = useRef<string>('');
  const demoSnapshotsRef = useRef<Record<string, AtrilRepertoireSnapshot>>({});
  const accessTokenRef = useRef<string | null>(null);
  const sessionRef = useRef<WorkspaceSession | null>(null);
  const deviceIdRef = useRef<string>('');
  const stageRef = useRef<AppStage>(stage);
  const boundAccountRef = useRef<BoundGoogleAccount | null>(boundAccount);
  const isActivatedRef = useRef<boolean>(isActivated);
  const existingGroupsRef = useRef<DriveSheetSummary[]>(existingGroups);
  const isAutoSyncRunningRef = useRef(false);
  const queuedAutoSyncRef = useRef(false);
  const isJoinedSyncInFlightRef = useRef(false);
  const lastJoinedSyncAtRef = useRef(0);
  const joinedSyncCooldownUntilRef = useRef(0);
  const [haltedJoinedSyncSheetId, setHaltedJoinedSyncSheetId] = useState<string | null>(null);
  const haltedJoinedSyncSheetIdRef = useRef<string | null>(null);
  const promotedGroupIdMapRef = useRef<Record<string, string>>({});
  const inFlightGroupPromotionsRef = useRef<Map<string, Promise<DriveSheetSummary>>>(new Map());
  const inFlightCreateGroupNamesRef = useRef<Map<string, Promise<void>>>(new Map());
  const inFlightAccessRefreshRef = useRef<Map<string, Promise<void>>>(new Map());
  const accessMutationVersionRef = useRef(0);
  const warnedJoinedSyncErrorKeyRef = useRef<string>('');
  const attendanceReadWarnedRef = useRef<Set<string>>(new Set());
  const attendanceReadCooldownUntilRef = useRef<Record<string, number>>({});
  const hasRefreshedHubFromDriveRef = useRef(false);
  const rateLimitBackoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectRetryAttemptRef = useRef(0);
  const runAutoBackgroundSyncRef = useRef<(forceRefreshHub?: boolean) => Promise<void>>(
    async () => {}
  );
  const handleJoinGroupRef = useRef<(linkOrId: string, memberName?: string) => Promise<void>>(
    async () => {}
  );
  const deletedGroupIdsRef = useRef<Set<string>>(new Set());
  const registeredSessionJoinsRef = useRef<Set<string>>(new Set());
  const [isTabSuperseded, setIsTabSuperseded] = useState(false);
  const isTabSupersededRef = useRef(false);
  const singleTabClaimRef = useRef<() => string>(() => '');
  const trashRef = useRef<AtrilDeletedSongBackup[]>(trash);
  const currentSnapshotRef = useRef<AtrilRepertoireSnapshot>({
    songs,
    repertorios,
    ritmosOrder,
    groupAccess,
    trash,
  });

  isTabSupersededRef.current = isTabSuperseded;

  accessTokenRef.current = accessToken;
  sessionRef.current = session;
  deviceIdRef.current = deviceId;
  stageRef.current = stage;
  boundAccountRef.current = boundAccount;
  isActivatedRef.current = isActivated;
  existingGroupsRef.current = existingGroups;
  trashRef.current = trash;
  currentSnapshotRef.current = { songs, repertorios, ritmosOrder, groupAccess, trash };

  // Modals & Navigation History / Last-View Restore
  const [hubModal, setHubModal] = useState<'none' | 'create' | 'join'>('none');
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareAccessError, setShareAccessError] = useState<string | null>(null);
  const [isEnablingShare, setIsEnablingShare] = useState(false);
  const [importPersonalModalOpen, setImportPersonalModalOpen] = useState(false);
  const [licenseModalOpen, setLicenseModalOpen] = useState(false);
  const [trashSummaryModalOpen, setTrashSummaryModalOpen] = useState(false);
  const [privacyModalOpen, setPrivacyModalOpen] = useState(false);
  const [initialWorkspaceNav, setInitialWorkspaceNav] =
    useState<Partial<WorkspaceNavigationState> | null>(null);
  const [externalWorkspaceNavCommand, setExternalWorkspaceNavCommand] =
    useState<ExternalWorkspaceNavCommand | null>(null);

  const defaultWorkspaceNavState = (): WorkspaceNavigationState => ({
    view: 'generos',
    activeContextMode: 'generos',
    activeGenero: '',
    activeRitmo: '',
    activeRepertorio: 'rep1',
    activeSongId: '',
    currentPlayingIndex: -1,
    modal: 'none',
  });

  const [workspaceNavState, setWorkspaceNavState] = useState<WorkspaceNavigationState>(
    defaultWorkspaceNavState
  );
  const workspaceNavRef = useRef<WorkspaceNavigationState>(defaultWorkspaceNavState());
  const lastPushedHistoryRef = useRef<AtrilHistoryState | null>(null);
  const isApplyingPopstateRef = useRef(false);
  const dismissingModalPopRef = useRef(false);
  const externalCommandSeqRef = useRef(0);
  const openPersonalRef = useRef<() => Promise<void>>(async () => {});
  const openExistingGroupRef = useRef<(sheet: DriveSheetSummary) => Promise<void>>(
    async () => {}
  );

  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>({
    isOpen: false,
    title: '',
    message: '',
    confirmLabel: 'Confirmar',
    tone: 'primary',
    onConfirm: () => {},
  });
  const [isConfirmBusy, setIsConfirmBusy] = useState(false);

  const activeUserEmail =
    (googleUser?.email || boundAccount?.email || '').trim().toLowerCase() || null;
  const activeUserShortName =
    formatShortPersonName(
      googleUser?.displayName || boundAccount?.displayName || activeUserEmail || ''
    ).toUpperCase() || 'ADMINISTRADOR';

  const getFallbackStageForAuthState = useCallback((): AppStage => {
    if (isActivatedRef.current || sessionRef.current?.isDemo) return 'hub';
    return boundAccountRef.current?.email ? 'activation' : 'google-connect';
  }, []);

  const getFreshDriveAccessToken = useCallback(
    async (opts?: {
      force?: boolean;
      emailHint?: string | null;
      userInitiated?: boolean;
      verifyLive?: boolean;
      allowInteractiveFallback?: boolean;
    }): Promise<string | null> => {
      const email =
        opts?.emailHint ??
        boundAccountRef.current?.email ??
        getCurrentAuthUser()?.email ??
        null;
      const renewed = await validateAndRefreshDriveToken({
        forceRefresh: Boolean(opts?.force),
        expectedEmail: email,
        userInitiated: Boolean(opts?.userInitiated),
        verifyLive: Boolean(opts?.verifyLive),
        allowInteractiveFallback: Boolean(opts?.allowInteractiveFallback),
      });
      if (renewed) {
        accessTokenRef.current = renewed;
        setAccessToken(renewed);
        setNeedsGoogleReconnect(false);
        setWorkspaceSyncNotice((prev) => (prev?.needsReconnect ? null : prev));
        return renewed;
      }
      if (!opts?.force && !opts?.verifyLive) {
        const cachedValid = await getAccessToken(email);
        if (cachedValid) {
          accessTokenRef.current = cachedValid;
          return cachedValid;
        }
      }
      if (accessTokenRef.current) {
        accessTokenRef.current = null;
        setAccessToken(null);
      }
      return null;
    },
    []
  );

  // Fullscreen & Screen WakeLock (fullscreen only toggles explicitly via top-bar button)
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => isDocumentFullscreen());
  const wakeLockRef = useRef<{ release?: () => Promise<void> } | null>(null);

  const handleToggleFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return;
    if (!isDocumentFullscreen() && !isFullscreen) {
      setIsFullscreen(true);
      void requestAppFullscreen();
    } else {
      setIsFullscreen(false);
      void exitAppFullscreen();
    }
  }, [isFullscreen]);

  // Sync Tailwind v4 dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
      try {
        localStorage.setItem('acordecloud_theme', 'dark');
      } catch {
        // ignore storage errors
      }
    } else {
      root.classList.remove('dark');
      try {
        localStorage.setItem('acordecloud_theme', 'light');
      } catch {
        // ignore storage errors
      }
    }
  }, [isDark]);

  const cleanSharedGroupUrlInSameTab = useCallback(() => {
    if (typeof window === 'undefined') return;
    const cleaned = buildCleanSameTabUrl(window.location.href);
    if (cleaned !== window.location.href) {
      try {
        window.history.replaceState(window.history.state, '', cleaned);
      } catch {
        // ignore history API restriction
      }
    }
  }, []);

  const refreshSupportPhoneInBackground = useCallback((minIntervalMs = 2_000) => {
    if (isTabSupersededRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void fetchRemoteSupportConfig({ minIntervalMs })
      .then((cfg) => {
        if (isTabSupersededRef.current) return;
        if (cfg?.digits) {
          setSupportPhone(cfg.digits);
        }
      })
      .catch(() => {});
  }, []);

  const revalidateLocalLicenseInBackground = useCallback(
    async (trigger: 'startup' | 'visibility' | 'online') => {
      if (isTabSupersededRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      const saved = loadSavedActivation();
      if (!saved?.activated) return;

      const storedCode = normalizeActivationCode(saved.codigo || saved.requestCode || '');
      if (!storedCode) return;
      if (deviceIdRef.current && saved.deviceId !== deviceIdRef.current) return;

      const result = await verifyLicenseViaAppsScript({
        code: storedCode,
        minIntervalMs: trigger === 'visibility' ? 2_000 : 0,
      });

      if (isTabSupersededRef.current) return;
      if (result.outcome !== 'revoked') return;

      // Ensure local activation still corresponds to the checked code before revoking
      const latestSaved = loadSavedActivation();
      if (!latestSaved?.activated) return;
      const latestCode = normalizeActivationCode(
        latestSaved.codigo || latestSaved.requestCode || ''
      );
      if (latestCode !== storedCode) return;

      clearActivationRecord();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      latestPendingSnapshotRef.current = null;
      activeWorkspaceKeyRef.current = '';

      const targetEmail = (
        boundAccountRef.current?.email ||
        latestSaved.email ||
        ''
      )
        .trim()
        .toLowerCase();
      const serverReason =
        result.reason ||
        'Tu código de activación fue eliminado o revocado por el administrador.';

      setIsActivated(false);
      setIsSyncing(false);
      setLicenseModalOpen(false);
      setShareModalOpen(false);
      setImportPersonalModalOpen(false);
      setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
      setSession(null);
      setWorkspaceSyncNotice(null);
      setHubError(null);
      setGeneratedCode((prev) => prev || storedCode);

      if (targetEmail) {
        setPendingEmail(targetEmail);
        if (deviceIdRef.current) {
          void deriveDeviceCode(targetEmail, deviceIdRef.current)
            .then((derived) => {
              if (!isTabSupersededRef.current) {
                setGeneratedCode(derived);
                saveLastRequestCode(derived);
              }
            })
            .catch(() => {});
        }
        setActivationNotice(serverReason);
        setStage('activation');
      } else {
        setActivationNotice(serverReason);
        setAuthError(serverReason);
        setStage('google-connect');
      }
    },
    []
  );

  const evictDeletedGroupForMember = useCallback(
    (sheetId: string, customMessage?: string) => {
      const cleanId = sheetId.trim();
      const cachedFolderId =
        loadGroupCache(cleanId)?.snapshot.groupAccess?.attendanceFolderId;
      deletedGroupIdsRef.current.add(cleanId);
      setPendingSharedGroupLink(null);
      setJoinedGroups(removeJoinedGroup(cleanId));
      clearLocalDriveAttendanceStateForFolder(cachedFolderId);
      removeGroupCache(cleanId);
      invalidateSpreadsheetCache(cleanId);
      clearWorkspaceSingersLocalStorage({
        mode: 'join-group',
        spreadsheetId: cleanId,
      });
      if (loadLastNavigation()?.spreadsheetId === cleanId) {
        clearLastNavigation();
      }
      cleanSharedGroupUrlInSameTab();

      const fallback = getFallbackStageForAuthState();
      const resolvedMsg =
        customMessage ?? 'El director eliminó este grupo';

      const activeSess = sessionRef.current;
      const isViewingDeletedGroup =
        activeSess?.spreadsheetId === cleanId ||
        pendingApprovalGroupRef.current?.spreadsheetId === cleanId ||
        activeWorkspaceKeyRef.current === `join-group:${cleanId}` ||
        activeWorkspaceKeyRef.current === `create-group:${cleanId}`;
      if (pendingApprovalGroupRef.current?.spreadsheetId === cleanId) {
        setPendingApprovalGroup(null);
        setPendingApprovalError(null);
      }
      if (isViewingDeletedGroup) {
        activeWorkspaceKeyRef.current = '';
        setIsSyncing(false);
        setIsLoadingWorkspace(false);
        setShareModalOpen(false);
        setTrashSummaryModalOpen(false);
        setImportPersonalModalOpen(false);
        setSession(null);
        setWorkspaceSyncNotice(null);
        setStage(fallback);
      }
      if (fallback === 'hub') {
        setHubError(resolvedMsg);
      } else if (fallback === 'activation') {
        setActivationNotice(resolvedMsg);
      } else {
        setAuthError(resolvedMsg);
      }
    },
    [cleanSharedGroupUrlInSameTab, getFallbackStageForAuthState, setPendingSharedGroupLink]
  );

  const evictDeletedOwnedGroup = useCallback(
    (groupId: string, customMessage?: string) => {
      const cleanId = groupId.trim();
      if (!cleanId) return;
      const idsToEvict = new Set<string>([cleanId]);
      for (const [k, v] of Object.entries(promotedGroupIdMapRef.current)) {
        if (k === cleanId || v === cleanId) {
          idsToEvict.add(k);
          idsToEvict.add(v);
          delete promotedGroupIdMapRef.current[k];
        }
      }

      for (const id of idsToEvict) {
        const cachedFolderId =
          loadGroupCache(id)?.snapshot.groupAccess?.attendanceFolderId;
        clearLocalDriveAttendanceStateForFolder(cachedFolderId);
        deletedGroupIdsRef.current.add(id);
        removePendingTrashGroupId(id);
        removeGroupCache(id);
        invalidateSpreadsheetCache(id);
        removeJoinedGroup(id);
        clearWorkspaceSingersLocalStorage({
          mode: 'create-group',
          spreadsheetId: id,
        });
      }

      const lastNav = loadLastNavigation();
      if (lastNav?.spreadsheetId && idsToEvict.has(lastNav.spreadsheetId)) {
        clearLastNavigation();
      }

      const cleanedOwned = loadOwnedGroupsCache().filter((g) => !idsToEvict.has(g.id));
      saveOwnedGroupsCache(cleanedOwned);
      setExistingGroups((prev) => {
        const filtered = prev.filter((g) => !idsToEvict.has(g.id));
        return filtered.length === prev.length ? prev : filtered;
      });
      setJoinedGroups(
        excludeOwnedFromJoinedGroups(
          loadJoinedGroups(),
          cleanedOwned,
          promotedGroupIdMapRef.current
        )
      );

      const activeSess = sessionRef.current;
      const isViewingEvictedGroup =
        (activeSess?.spreadsheetId && idsToEvict.has(activeSess.spreadsheetId)) ||
        Array.from(idsToEvict).some(
          (id) =>
            activeWorkspaceKeyRef.current === `create-group:${id}` ||
            activeWorkspaceKeyRef.current === `join-group:${id}`
        );

      if (isViewingEvictedGroup) {
        const fallback = getFallbackStageForAuthState();
        const deletedMsg =
          customMessage ??
          'Este grupo ya no existe o fue enviado a la papelera de Google Drive.';
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        activeWorkspaceKeyRef.current = '';
        setIsSyncing(false);
        setIsLoadingWorkspace(false);
        setShareModalOpen(false);
        setTrashSummaryModalOpen(false);
        setImportPersonalModalOpen(false);
        setSession(null);
        setWorkspaceSyncNotice(null);
        cleanSharedGroupUrlInSameTab();
        setStage(fallback);
        if (fallback === 'hub') {
          setHubError(deletedMsg);
        } else if (fallback === 'activation') {
          setActivationNotice(deletedMsg);
        } else {
          setAuthError(deletedMsg);
        }
      }
    },
    [cleanSharedGroupUrlInSameTab, getFallbackStageForAuthState]
  );

  // Track online / offline connectivity live and trigger background upload (using cached token only) + support config + license revalidation
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      if (isTabSupersededRef.current) return;
      reconnectRetryAttemptRef.current = 0;
      refreshSupportPhoneInBackground(1_000);
      void revalidateLocalLicenseInBackground('online');
      if (stageRef.current === 'hub' || stageRef.current === 'workspace') {
        void runAutoBackgroundSyncRef.current(false);
      }
    };
    const onOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refreshSupportPhoneInBackground, revalidateLocalLicenseInBackground]);

  // Background license revalidation via Apps Script fetch when returning to the app/tab (never invokes GIS popups)
  useEffect(() => {
    const onVisibilityChange = () => {
      if (isTabSupersededRef.current) return;
      if (document.visibilityState !== 'visible') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void revalidateLocalLicenseInBackground('visibility');
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [revalidateLocalLicenseInBackground]);

  // Single-tab lock (WhatsApp Web style): new tab or link claim supersedes older open tabs & pauses all background sync/queries
  useEffect(() => {
    const guard = startSingleTabGuard({
      onTakeover: () => {
        isTabSupersededRef.current = true;
        setIsTabSuperseded(true);
        queuedAutoSyncRef.current = false;
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        if (rateLimitBackoffTimerRef.current) {
          clearTimeout(rateLimitBackoffTimerRef.current);
          rateLimitBackoffTimerRef.current = null;
        }
        if (reconnectRetryTimerRef.current) {
          clearTimeout(reconnectRetryTimerRef.current);
          reconnectRetryTimerRef.current = null;
        }
        setIsSyncing(false);
        setShareModalOpen(false);
        setImportPersonalModalOpen(false);
        setLicenseModalOpen(false);
        setTrashSummaryModalOpen(false);
        setPrivacyModalOpen(false);
      },
    });
    singleTabClaimRef.current = guard.claim;
    return () => {
      guard.stop();
    };
  }, []);

  // Keep ATRIL group invite links and PWA launches loading inside the same active tab/view without extra tabs
  useEffect(() => {
    const routeUrlInSameTab = (rawUrl: string): boolean => {
      const payload = extractShareGroupPayload(rawUrl);
      if (!payload?.spreadsheetId) return false;
      singleTabClaimRef.current();
      isTabSupersededRef.current = false;
      setIsTabSuperseded(false);
      setShareModalOpen(false);
      setImportPersonalModalOpen(false);
      setLicenseModalOpen(false);
      setTrashSummaryModalOpen(false);
      setPrivacyModalOpen(false);
      try {
        window.focus();
      } catch {
        // ignore browser focus restriction
      }
      if (
        (stageRef.current === 'hub' ||
          stageRef.current === 'workspace' ||
          stageRef.current === 'pending-approval') &&
        (isActivatedRef.current ||
          sessionRef.current?.isDemo ||
          Boolean(accessTokenRef.current))
      ) {
        void handleJoinGroupRef.current(rawUrl).catch(() => {});
      } else {
        setPendingSharedGroupLink(rawUrl);
      }
      return true;
    };

    const handleSameTabGroupLinkClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = anchor.getAttribute('href') || '';
      if (!rawHref || rawHref.startsWith('#')) return;
      if (/wa\.me|docs\.google\.com|drive\.google\.com/i.test(rawHref)) return;

      let resolvedUrl: URL | null = null;
      try {
        resolvedUrl = new URL(rawHref, window.location.href);
      } catch {
        return;
      }
      if (resolvedUrl.origin !== window.location.origin) return;

      const hasInviteQuery =
        resolvedUrl.searchParams.has('g') ||
        resolvedUrl.searchParams.has('grupo') ||
        resolvedUrl.searchParams.has('sheetId') ||
        resolvedUrl.searchParams.has('d') ||
        resolvedUrl.searchParams.has('token');
      if (hasInviteQuery && routeUrlInSameTab(resolvedUrl.href)) {
        event.preventDefault();
        return;
      }

      // Prevent internal app links marked target="_blank" from opening duplicate ATRIL tabs
      if (
        anchor.target === '_blank' &&
        resolvedUrl.pathname === window.location.pathname
      ) {
        event.preventDefault();
        if (resolvedUrl.href !== window.location.href) {
          try {
            window.history.replaceState(window.history.state, '', resolvedUrl.href);
          } catch {
            // ignore
          }
        }
      }
    };

    const handlePopOrHashState = (event?: Event) => {
      const popEvt = event as PopStateEvent | undefined;
      const navState = popEvt?.state;

      if (isAtrilHistoryState(navState)) {
        if (dismissingModalPopRef.current) {
          dismissingModalPopRef.current = false;
          lastPushedHistoryRef.current = navState;
          if (navState.modal !== 'share') {
            setShareModalOpen(false);
          }
          if (navState.modal !== 'import') {
            setImportPersonalModalOpen(false);
          }
          if (navState.modal !== 'license') {
            setLicenseModalOpen(false);
          }
          if (navState.modal !== 'privacy') {
            setPrivacyModalOpen(false);
          }
          if (navState.modal !== 'trash-summary') {
            setTrashSummaryModalOpen(false);
          }
          return;
        }

        isApplyingPopstateRef.current = true;
        lastPushedHistoryRef.current = navState;

        setShareModalOpen(navState.modal === 'share');
        setImportPersonalModalOpen(navState.modal === 'import');
        setLicenseModalOpen(navState.modal === 'license');
        setPrivacyModalOpen(navState.modal === 'privacy');
        setTrashSummaryModalOpen(navState.modal === 'trash-summary');
      } else {
        const params = new URLSearchParams(window.location.search);
        const sharedParam =
          params.get('g') ||
          params.get('grupo') ||
          params.get('sheetId') ||
          params.get('d') ||
          params.get('token');
        if (sharedParam) {
          routeUrlInSameTab(window.location.href);
        }
        return;
      }

      if (navState.stage === 'hub') {
        const fallback = getFallbackStageForAuthState();
        if (fallback !== 'hub') {
          setHubModal('none');
          if (stageRef.current !== fallback) {
            if (debounceTimerRef.current) {
              clearTimeout(debounceTimerRef.current);
              debounceTimerRef.current = null;
            }
            activeWorkspaceKeyRef.current = '';
            setSession(null);
            setWorkspaceSyncNotice(null);
            cleanSharedGroupUrlInSameTab();
            setStage(fallback);
          }
          setTimeout(() => {
            isApplyingPopstateRef.current = false;
          }, 0);
          return;
        }
        setHubModal(
          navState.modal === 'create-group'
            ? 'create'
            : navState.modal === 'join-group'
              ? 'join'
              : 'none'
        );
        if (stageRef.current !== 'hub') {
          if (debounceTimerRef.current) {
            clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
          }
          activeWorkspaceKeyRef.current = '';
          setWorkspaceSyncNotice(null);
          cleanSharedGroupUrlInSameTab();
          setStage('hub');
        }
      } else if (navState.stage === 'workspace') {
        setHubModal('none');
        const targetWsNav: WorkspaceNavigationState = {
          view: navState.view || 'generos',
          activeContextMode: navState.contextMode || 'generos',
          activeGenero: navState.genero || '',
          activeRitmo: navState.ritmo || '',
          activeRepertorio: navState.repertorioId || 'rep1',
          activeSongId: navState.songId || '',
          currentPlayingIndex: navState.playingIndex ?? -1,
          modal:
            navState.modal === 'singer-select' || navState.modal === 'singer-keys'
              ? navState.modal
              : 'none',
        };
        workspaceNavRef.current = targetWsNav;
        setWorkspaceNavState(targetWsNav);

        if (stageRef.current !== 'workspace') {
          if (sessionRef.current) {
            activeWorkspaceKeyRef.current =
              sessionRef.current.mode === 'personal'
                ? 'personal:main'
                : `${sessionRef.current.mode}:${sessionRef.current.spreadsheetId || sessionRef.current.clientKey || sessionRef.current.workspaceName}`;
            setInitialWorkspaceNav(targetWsNav);
            setStage('workspace');
          } else {
            setStage(getFallbackStageForAuthState());
          }
        } else {
          externalCommandSeqRef.current += 1;
          setExternalWorkspaceNavCommand({
            ...targetWsNav,
            seq: externalCommandSeqRef.current,
          });
        }
      }

      setTimeout(() => {
        isApplyingPopstateRef.current = false;
      }, 0);
    };

    const winWithLaunch = window as Window & {
      launchQueue?: {
        setConsumer?: (
          consumer: (launchParams: { targetURL?: string }) => void
        ) => void;
      };
    };
    winWithLaunch.launchQueue?.setConsumer?.((launchParams) => {
      if (launchParams?.targetURL) {
        routeUrlInSameTab(launchParams.targetURL);
      }
    });

    document.addEventListener('click', handleSameTabGroupLinkClick);
    window.addEventListener('popstate', handlePopOrHashState);
    window.addEventListener('hashchange', handlePopOrHashState);
    return () => {
      document.removeEventListener('click', handleSameTabGroupLinkClick);
      window.removeEventListener('popstate', handlePopOrHashState);
      window.removeEventListener('hashchange', handlePopOrHashState);
    };
  }, []);

  // Cross-tab synchronization via storage event + window focus/visibilitychange
  useEffect(() => {
    const syncCrossTabState = (changedKey?: string | null, newValue?: string | null) => {
      if (isTabSupersededRef.current) return;
      if (changedKey !== undefined) {
        syncWorkspaceCacheFromStorageKey(changedKey, newValue);
      } else {
        refreshWorkspaceCacheFromLocalStorage();
      }

      if (changedKey === undefined || changedKey === null || changedKey === 'acordecloud_theme') {
        try {
          setIsDark(localStorage.getItem('acordecloud_theme') !== 'light');
        } catch {
          // ignore
        }
      }

      // Sync bound account / activation status across tabs
      if (
        changedKey === undefined ||
        changedKey === null ||
        changedKey === WORKSPACE_STORAGE_KEYS.BOUND_ACCOUNT_KEY ||
        changedKey === WORKSPACE_STORAGE_KEYS.ACTIVATION_RECORD_KEY
      ) {
        const latestBound = getBoundGoogleAccount();
        const latestAct = loadSavedActivation();
        const prevBoundEmail = boundAccountRef.current?.email?.toLowerCase() ?? null;
        const nextBoundEmail = latestBound?.email?.toLowerCase() ?? null;
        if (prevBoundEmail !== nextBoundEmail) {
          setBoundAccount(latestBound);
        }
        const nextActivated = Boolean(
          latestAct?.activated &&
            (!deviceIdRef.current || latestAct.deviceId === deviceIdRef.current)
        );
        if (nextActivated !== isActivatedRef.current) {
          setIsActivated(nextActivated);
          if (nextActivated && latestBound?.email) {
            setPendingEmail(latestBound.email);
            if (latestAct?.requestCode) {
              setGeneratedCode(latestAct.requestCode);
            }
            if (
              !pendingSharedGroupRef.current &&
              (stageRef.current === 'google-connect' || stageRef.current === 'activation')
            ) {
              setStage('hub');
            }
          } else if (!nextActivated && stageRef.current !== 'loading') {
            setStage(latestBound?.email ? 'activation' : 'google-connect');
          }
        } else if (
          !isActivatedRef.current &&
          latestBound?.email &&
          stageRef.current === 'google-connect'
        ) {
          setPendingEmail(latestBound.email);
          setStage('activation');
        }
      }

      if (
        changedKey === undefined ||
        changedKey === null ||
        changedKey === SUPPORT_PHONE_STORAGE_KEY
      ) {
        setSupportPhone(getCachedSupportPhone().digits);
      }

      // Sync Google Drive token session across tabs via IndexedDB
      if (
        changedKey === undefined ||
        changedKey === null ||
        changedKey === WORKSPACE_STORAGE_KEYS.SESSION_PULSE_KEY
      ) {
        const emailHint = getBoundGoogleAccount()?.email || getCurrentAuthUser()?.email || null;
        if (
          changedKey === WORKSPACE_STORAGE_KEYS.SESSION_PULSE_KEY &&
          typeof newValue === 'string'
        ) {
          try {
            const parsed = JSON.parse(newValue) as { action?: string };
            if (parsed.action === 'signed-out') {
              clearLocalTabDriveTokenCache();
              setAccessToken(null);
            }
          } catch {
            // ignore
          }
        }
        void loadCachedDriveTokenAsync(emailHint, { preferIdb: true })
          .then((tok) => {
            if (tok && tok !== accessTokenRef.current) {
              setAccessToken(tok);
            } else if (!tok && accessTokenRef.current) {
              setAccessToken(null);
            }
          })
          .catch(() => {});
      }

      const activeSess = sessionRef.current;
      if (activeSess?.isDemo) {
        if (
          changedKey === WORKSPACE_STORAGE_KEYS.OWNED_GROUPS_CACHE_KEY &&
          typeof newValue === 'string'
        ) {
          const trashSet = new Set([
            ...deletedGroupIdsRef.current,
            ...loadPendingTrashGroupIds(),
          ]);
          const nextOwned = loadOwnedGroupsCache().filter((g) => !trashSet.has(g.id));
          setExistingGroups(nextOwned);
        }
        if (
          changedKey === WORKSPACE_STORAGE_KEYS.JOINED_GROUPS_KEY &&
          typeof newValue === 'string'
        ) {
          setJoinedGroups(
            excludeOwnedFromJoinedGroups(
              loadJoinedGroups(),
              existingGroupsRef.current,
              promotedGroupIdMapRef.current
            )
          );
        }
        return;
      }

      const trashSet = new Set([
        ...deletedGroupIdsRef.current,
        ...loadPendingTrashGroupIds(),
      ]);
      for (const id of loadPendingTrashGroupIds()) {
        deletedGroupIdsRef.current.add(id);
      }

      const nextOwned = loadOwnedGroupsCache().filter((g) => !trashSet.has(g.id));
      const prevOwnedIds = existingGroupsRef.current.map((g) => g.id).join('|');
      const nextOwnedIds = nextOwned.map((g) => g.id).join('|');
      if (prevOwnedIds !== nextOwnedIds || changedKey === WORKSPACE_STORAGE_KEYS.OWNED_GROUPS_CACHE_KEY) {
        setExistingGroups(nextOwned);
      }

      const nextJoined = excludeOwnedFromJoinedGroups(
        loadJoinedGroups(),
        nextOwned,
        promotedGroupIdMapRef.current
      );
      setJoinedGroups((prev) => {
        const prevSig = prev.map((g) => `${g.spreadsheetId}:${g.name}`).join('|');
        const nextSig = nextJoined.map((g) => `${g.spreadsheetId}:${g.name}`).join('|');
        return prevSig === nextSig ? prev : nextJoined;
      });

      if (stageRef.current === 'workspace' && activeSess) {
        if (activeSess.mode === 'personal') {
          const personalCached = loadPersonalCache();
          if (personalCached) {
            setSongs((prevSongs) => {
              // Avoid redundant state churn if snapshot already matches current UI
              return areSnapshotsEqual(
                { songs: prevSongs, repertorios, ritmosOrder, groupAccess, trash },
                personalCached.snapshot
              )
                ? prevSongs
                : personalCached.snapshot.songs;
            });
            setRepertorios((prevReps) =>
              JSON.stringify(prevReps) === JSON.stringify(personalCached.snapshot.repertorios)
                ? prevReps
                : personalCached.snapshot.repertorios
            );
            setRitmosOrder((prevOrder) =>
              JSON.stringify(prevOrder) === JSON.stringify(personalCached.snapshot.ritmosOrder)
                ? prevOrder
                : personalCached.snapshot.ritmosOrder
            );
            setTrash((prevTrash) =>
              JSON.stringify(prevTrash) === JSON.stringify(personalCached.snapshot.trash ?? [])
                ? prevTrash
                : (personalCached.snapshot.trash ?? [])
            );
            setLastDriveSyncAt(getCacheLastSyncedAt(personalCached));
            if (
              personalCached.spreadsheetId &&
              personalCached.spreadsheetId !== activeSess.spreadsheetId
            ) {
              setSession((prev) =>
                prev && prev.mode === 'personal'
                  ? {
                      ...prev,
                      spreadsheetId: personalCached.spreadsheetId ?? prev.spreadsheetId,
                      spreadsheetUrl: personalCached.spreadsheetUrl ?? prev.spreadsheetUrl,
                    }
                  : prev
              );
            }
          }
        } else if (activeSess.mode === 'create-group' && activeSess.spreadsheetId) {
          const curId = activeSess.spreadsheetId;
          const promotedMatch = isLocalPendingGroupId(curId)
            ? findMatchingGroupByNameOrId(nextOwned, activeSess.workspaceName)
            : undefined;
          const resolvedId =
            promotedMatch && !isLocalPendingGroupId(promotedMatch.id)
              ? promotedMatch.id
              : promotedGroupIdMapRef.current[curId] || curId;

          const resolvedCache = loadGroupCache(resolvedId);
          const stillInOwned = nextOwned.some((g) => g.id === resolvedId || g.id === curId);
          const wasDeletedInOtherTab =
            trashSet.has(curId) ||
            trashSet.has(resolvedId) ||
            (!stillInOwned && !resolvedCache && nextOwned.length >= 0 && changedKey !== undefined && (changedKey === WORKSPACE_STORAGE_KEYS.OWNED_GROUPS_CACHE_KEY || changedKey === `${WORKSPACE_STORAGE_KEYS.GROUP_CACHE_PREFIX}${curId}` || changedKey === null));

          if (wasDeletedInOtherTab) {
            deletedGroupIdsRef.current.add(curId);
            deletedGroupIdsRef.current.add(resolvedId);
            activeWorkspaceKeyRef.current = '';
            setShareModalOpen(false);
            setTrashSummaryModalOpen(false);
            setSession(null);
            setStage(getFallbackStageForAuthState());
            return;
          }

          if (resolvedId !== curId) {
            promotedGroupIdMapRef.current[curId] = resolvedId;
            activeWorkspaceKeyRef.current = `create-group:${resolvedId}`;
            setSession((prev) =>
              prev && prev.mode === 'create-group' && prev.spreadsheetId === curId
                ? {
                    ...prev,
                    spreadsheetId: resolvedId,
                    spreadsheetUrl:
                      resolvedCache?.spreadsheetUrl ??
                      buildDriveFileViewUrl(resolvedId),
                    shareInviteUrl: isLocalPendingGroupId(resolvedId)
                      ? null
                      : buildGroupInviteUrl(resolvedId, resolvedCache?.title || prev.workspaceName),
                    isPublicReadOnly: Boolean(resolvedCache?.isPublicReadOnly),
                    clientKey: prev.clientKey ?? curId,
                  }
                : prev
            );
          }

          if (resolvedCache) {
            setSongs((prevSongs) =>
              areSnapshotsEqual(
                { songs: prevSongs, repertorios, ritmosOrder, groupAccess, trash },
                resolvedCache.snapshot
              )
                ? prevSongs
                : resolvedCache.snapshot.songs
            );
            setRepertorios((prevReps) =>
              JSON.stringify(prevReps) === JSON.stringify(resolvedCache.snapshot.repertorios)
                ? prevReps
                : resolvedCache.snapshot.repertorios
            );
            setRitmosOrder((prevOrder) =>
              JSON.stringify(prevOrder) === JSON.stringify(resolvedCache.snapshot.ritmosOrder)
                ? prevOrder
                : resolvedCache.snapshot.ritmosOrder
            );
            setTrash((prevTrash) =>
              JSON.stringify(prevTrash) === JSON.stringify(resolvedCache.snapshot.trash ?? [])
                ? prevTrash
                : (resolvedCache.snapshot.trash ?? [])
            );
            setLastDriveSyncAt(getCacheLastSyncedAt(resolvedCache));
            setGroupAccess(resolvedCache.snapshot.groupAccess ?? DEFAULT_GROUP_ACCESS);
            setJoinedDevices(resolvedCache.snapshot.groupAccess?.joinedDevices || []);
            setBlockedDevices(resolvedCache.snapshot.groupAccess?.blockedDevices || []);
          }
        } else if (activeSess.mode === 'join-group' && activeSess.spreadsheetId) {
          const joinedCache = loadGroupCache(activeSess.spreadsheetId);
          if (joinedCache?.lastAccessBlocked) {
            activeWorkspaceKeyRef.current = '';
            setTrashSummaryModalOpen(false);
            setSession(null);
            setStage(getFallbackStageForAuthState());
            return;
          }
          if (joinedCache) {
            setSongs((prevSongs) =>
              areSnapshotsEqual(
                { songs: prevSongs, repertorios, ritmosOrder, groupAccess, trash },
                joinedCache.snapshot
              )
                ? prevSongs
                : joinedCache.snapshot.songs
            );
            setRepertorios((prevReps) =>
              JSON.stringify(prevReps) === JSON.stringify(joinedCache.snapshot.repertorios)
                ? prevReps
                : joinedCache.snapshot.repertorios
            );
            setRitmosOrder((prevOrder) =>
              JSON.stringify(prevOrder) === JSON.stringify(joinedCache.snapshot.ritmosOrder)
                ? prevOrder
                : joinedCache.snapshot.ritmosOrder
            );
            setTrash((prevTrash) =>
              JSON.stringify(prevTrash) === JSON.stringify(joinedCache.snapshot.trash ?? [])
                ? prevTrash
                : (joinedCache.snapshot.trash ?? [])
            );
            setLastDriveSyncAt(getCacheLastSyncedAt(joinedCache));
          }
        }
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if (isTabSupersededRef.current) return;
      if (isGroupNavStorageKey(e.key)) return;
      syncCrossTabState(e.key, e.newValue);
    };
    const handleFocus = () => {
      if (isTabSupersededRef.current) return;
      syncCrossTabState();
    };
    const handleVisibility = () => {
      if (isTabSupersededRef.current) return;
      if (document.visibilityState === 'visible') {
        syncCrossTabState();
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [groupAccess, repertorios, ritmosOrder, trash, getFallbackStageForAuthState]);

  // Keep Fullscreen state synchronized with browser Esc / OS exits (including webkit/ms)
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(isDocumentFullscreen());
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    document.addEventListener('msfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
      document.removeEventListener('msfullscreenchange', handleFsChange);
    };
  }, []);

  // Global Screen Wake Lock (prevents sleep/timeout and re-acquires immediately on return from background)
  useEffect(() => {
    let active = true;
    const requestWakeLock = async () => {
      if (!active || document.visibilityState !== 'visible') return;
      if (wakeLockRef.current) return;
      try {
        const nav = navigator as Navigator & {
          wakeLock?: {
            request: (type: 'screen') => Promise<{
              release: () => Promise<void>;
              addEventListener?: (evt: string, cb: () => void) => void;
            }>;
          };
        };
        if (!nav.wakeLock) return;
        const sentinel = await nav.wakeLock.request('screen');
        if (!active) {
          void sentinel.release().catch(() => {});
          return;
        }
        wakeLockRef.current = sentinel;
        sentinel.addEventListener?.('release', () => {
          if (wakeLockRef.current === sentinel) {
            wakeLockRef.current = null;
          }
        });
      } catch {
        // Ignore if unsupported or awaiting user gesture
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void requestWakeLock();
      }
    };
    const handleFocus = () => {
      void requestWakeLock();
    };
    const handleGesture = () => {
      if (!wakeLockRef.current) {
        void requestWakeLock();
      }
    };

    void requestWakeLock();
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('keydown', handleGesture);
      if (wakeLockRef.current?.release) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, []);

  const registerDeviceJoinToGroup = useCallback(
    async (
      sheetId: string,
      devId: string,
      name?: string,
      email?: string,
      options?: {
        groupOwnerUid?: string;
        isDemo?: boolean;
        snapshot?: AtrilRepertoireSnapshot;
        skipRemote?: boolean;
        forceRemoteWrite?: boolean;
        accessToken?: string | null;
        attendanceFolderId?: string | null;
        authUser?: User | null;
        status?: 'pending' | 'approved';
      }
    ): Promise<{
      allowed: boolean;
      reason?: string;
      entry?: GroupDeviceEntry;
      attendanceError?: string;
      attendanceStatus?: number;
    }> => {
      const cleanDevId = (devId || deviceIdRef.current || 'DEV-LOCAL').trim().toUpperCase();
      const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
      const resolvedAuthUser = options?.authUser ?? getCurrentAuthUser();
      const boundDisp = boundAccountRef.current?.displayName || '';
      const nonEmailBoundDisp = boundDisp && !boundDisp.includes('@') ? boundDisp : '';
      const preferredInput =
        (name && !/^DEV-/i.test(name) && !/^Equipo\s+/i.test(name) && !name.includes(' · ')
          ? name
          : '') ||
        resolvedAuthUser?.displayName ||
        nonEmailBoundDisp ||
        loadMemberDisplayName() ||
        name ||
        '';
      const resolvedLabel = resolveGuestDisplayLabel(preferredInput, ua);
      const cleanName = resolvedLabel.name;
      const cleanEmail = (email || resolvedAuthUser?.email || '').trim().toLowerCase() || undefined;
      const nowIso = new Date().toISOString();

      const targetDemoKey = `group:${sheetId}`;
      const cached = loadGroupCache(sheetId);
      const baseAccess =
        options?.snapshot?.groupAccess ??
        (options?.isDemo ? demoSnapshotsRef.current[targetDemoKey]?.groupAccess : undefined) ??
        cached?.snapshot.groupAccess;

      const check = checkGroupMemberAccess(baseAccess, cleanEmail, cleanDevId);
      if (!check.allowed) {
        return { allowed: false, reason: check.reason };
      }

      const joinRequestStatus = checkGroupJoinRequestStatus(baseAccess, cleanEmail, cleanDevId);
      const resolvedJoinStatus: 'pending' | 'approved' =
        options?.status ?? (joinRequestStatus.status === 'approved' ? 'approved' : 'pending');

      const existingEntry = (baseAccess?.joinedDevices || []).find(
        (d) => d.deviceId.trim().toUpperCase() === cleanDevId
      );
      const entry: GroupDeviceEntry = {
        deviceId: cleanDevId,
        name: cleanName,
        browser: resolvedLabel.browser,
        ...(cleanEmail ? { email: cleanEmail } : {}),
        status: resolvedJoinStatus,
        joinedAt: existingEntry?.joinedAt || nowIso,
        lastSeenAt: nowIso,
      };

      const isDemoOrLocal =
        Boolean(options?.isDemo) || isLocalPendingGroupId(sheetId);

      if (isDemoOrLocal) {
        const existingDemo = demoSnapshotsRef.current[targetDemoKey] ?? options?.snapshot;
        if (existingDemo) {
          demoSnapshotsRef.current[targetDemoKey] = {
            ...existingDemo,
            groupAccess: upsertJoinedDeviceEntry(existingDemo.groupAccess, entry),
          };
        }
        return { allowed: true, entry };
      }

      const latestCached = loadGroupCache(sheetId);
      const baseSnap = latestCached?.snapshot ?? options?.snapshot;
      if (baseSnap) {
        const updatedAccess = upsertJoinedDeviceEntry(baseSnap.groupAccess, entry);
        saveGroupCache(sheetId, {
          title: latestCached?.title || 'GRUPO COMPARTIDO',
          spreadsheetId: sheetId,
          spreadsheetUrl:
            latestCached?.spreadsheetUrl ?? buildDriveFileViewUrl(sheetId),
          isPublicReadOnly: true,
          snapshot: {
            ...baseSnap,
            groupAccess: updatedAccess,
          },
          syncedSnapshot: latestCached?.syncedSnapshot,
          updatedAt: nowIso,
          pendingSync: Boolean(latestCached?.pendingSync),
          lastAccessBlocked: false,
        });
      }

      const folderId = (
        options?.attendanceFolderId ??
        baseAccess?.attendanceFolderId ??
        ''
      ).trim();
      const driveToken = (options?.accessToken ?? accessTokenRef.current ?? '').trim();

      if (!isDemoOrLocal && !options?.skipRemote && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        if (!folderId) {
          const missingFolderMsg =
            'No se pudo enviar tu solicitud: este grupo no tiene carpeta de asistencia (attendanceFolderId) configurada en Google Drive.';
          console.error('[ATRIL Asistencia Drive] El grupo no tiene attendanceFolderId configurado; no se pudo crear <deviceId>.json:', {
            sheetId,
            attendanceFolderId: '',
            deviceId: cleanDevId,
            email: cleanEmail,
          });
          return { allowed: true, entry, attendanceError: missingFolderMsg };
        }
        if (!driveToken) {
          if (options?.forceRemoteWrite) {
            const missingTokMsg =
              'No se pudo enviar tu solicitud: falta tu sesión de Google Drive. Inicia sesión con Google nuevamente.';
            console.error('[ATRIL Asistencia Drive] Falta token OAuth del invitado para crear <deviceId>.json en attendanceFolderId:', {
              sheetId,
              attendanceFolderId: folderId,
              deviceId: cleanDevId,
              email: cleanEmail,
            });
            return { allowed: true, entry, attendanceError: missingTokMsg };
          }
        } else {
          registeredSessionJoinsRef.current.add(`${sheetId}:${cleanDevId}`);
          const fileName = `${cleanDevId}.json`;
          try {
            const driveEntry = await registerGuestDriveAttendance({
              accessToken: driveToken,
              attendanceFolderId: folderId,
              deviceId: cleanDevId,
              name: preferredInput || cleanName,
              email: cleanEmail,
              status: resolvedJoinStatus,
              userAgent: ua,
              forceRefresh: Boolean(options?.forceRemoteWrite),
            });
            return { allowed: true, entry: driveEntry ?? entry };
          } catch (err) {
            const errStatus = err instanceof GoogleWorkspaceError ? err.status : undefined;
            const errMsg = err instanceof Error ? err.message : String(err);
            console.error('[ATRIL Asistencia Drive] Error al crear/actualizar archivo de asistencia en Drive:', {
              status: errStatus,
              attendanceFolderId: folderId,
              fileName,
              sheetId,
              deviceId: cleanDevId,
              email: cleanEmail,
              error: errMsg,
            });
            let finalErr: unknown = err;
            if (err instanceof GoogleWorkspaceError && err.status === 401) {
              invalidateAccessToken();
              accessTokenRef.current = null;
              setAccessToken(null);
              const refreshedTok = await getFreshDriveAccessToken({
                force: true,
                emailHint: cleanEmail,
                userInitiated: Boolean(options?.forceRemoteWrite),
                allowInteractiveFallback: false,
              }).catch(() => null);
              if (refreshedTok) {
                try {
                  const retryEntry = await registerGuestDriveAttendance({
                    accessToken: refreshedTok,
                    attendanceFolderId: folderId,
                    deviceId: cleanDevId,
                    name: preferredInput || cleanName,
                    email: cleanEmail,
                    status: resolvedJoinStatus,
                    userAgent: ua,
                    forceRefresh: true,
                  });
                  if (retryEntry) {
                    return { allowed: true, entry: retryEntry };
                  }
                } catch (retryErr) {
                  finalErr = retryErr;
                  console.error('[ATRIL Asistencia Drive] Falló el reintento de registro de asistencia en Drive:', {
                    status: retryErr instanceof GoogleWorkspaceError ? retryErr.status : undefined,
                    attendanceFolderId: folderId,
                    fileName,
                    sheetId,
                    deviceId: cleanDevId,
                    error: retryErr instanceof Error ? retryErr.message : String(retryErr),
                  });
                }
              }
            }
            registeredSessionJoinsRef.current.delete(`${sheetId}:${cleanDevId}`);
            const finalStatus =
              finalErr instanceof GoogleWorkspaceError ? finalErr.status : errStatus;
            const finalDetail =
              finalErr instanceof Error && finalErr.message
                ? finalErr.message
                : errMsg || 'Error desconocido al escribir en Google Drive.';
            const statusSuffix = finalStatus ? ` (HTTP ${finalStatus})` : '';
            const hint =
              finalStatus === 403
                ? ' Verifica que la carpeta de asistencia tenga permiso público de edición.'
                : finalStatus === 404
                  ? ' La carpeta de asistencia no existe o fue eliminada.'
                  : '';
            const visibleMsg = `No se pudo registrar tu solicitud en Google Drive${statusSuffix}: ${finalDetail}${hint}`;
            return {
              allowed: true,
              entry,
              attendanceError: visibleMsg,
              attendanceStatus: finalStatus,
            };
          }
        }
      }

      return { allowed: true, entry };
    },
    [getFreshDriveAccessToken]
  );

  // Initialize device identity, activation check, permanent bound Google account, URL params (?grupo= / ?autostart=1)
  useEffect(() => {
    let mounted = true;

    const unsubscribeAuth = initAuth(
      (user, token) => {
        if (!mounted) return;
        const bound = getBoundGoogleAccount();
        const userEmail = (user.email || '').trim().toLowerCase();
        if (bound && userEmail && userEmail !== bound.email.toLowerCase()) {
          const lockedMsg = getLockedAccountMessage(bound.email);
          void logoutGoogle();
          setGoogleUser(null);
          setAccessToken(null);
          setAuthError(lockedMsg);
          setHubError(lockedMsg);
          return;
        }
        setGoogleUser(user);
        setAccessToken(token);
      },
      () => {
        if (!mounted) return;
        setAccessToken(null);
      }
    );

    const tryOpenPendingSharedGroup = async (
      sharedGroupParam: string,
      devId: string,
      loadedBound: BoundGoogleAccount | null,
      tok: string | null,
      openOptions?: {
        requireOAuthToken?: boolean;
        authUserOverride?: User | null;
      }
    ): Promise<boolean> => {
      const sharePayload = extractShareGroupPayload(sharedGroupParam);
      const groupSheetId = sharePayload?.spreadsheetId ?? null;
      if (!groupSheetId) {
        setPendingSharedGroupLink(null);
        cleanSharedGroupUrlInSameTab();
        return false;
      }

      const trashSet = new Set([
        ...deletedGroupIdsRef.current,
        ...loadPendingTrashGroupIds(),
      ]);
      if (trashSet.has(groupSheetId)) {
        evictDeletedGroupForMember(groupSheetId);
        return false;
      }

      const activeAuthUser = openOptions?.authUserOverride ?? getCurrentAuthUser();
      const emailForCheck =
        loadedBound?.email ?? activeAuthUser?.email ?? getStoredDriveUserEmail() ?? null;
      const authUidForCheck = activeAuthUser?.uid ?? null;
      const rawBoundDisplay =
        loadedBound?.displayName && !loadedBound.displayName.includes('@')
          ? loadedBound.displayName
          : '';
      const preferredRealName = (
        activeAuthUser?.displayName ||
        rawBoundDisplay ||
        loadMemberDisplayName() ||
        ''
      ).trim();
      const shortMemberName = preferredRealName
        ? resolveGuestDisplayLabel(preferredRealName).name
        : getFriendlyDeviceLabel('');
      const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;

      const ownedCandidates = loadOwnedGroupsCache().filter(
        (g) => !trashSet.has(g.id)
      );
      const ownedMatch = findOwnedGroupForSharedLink(
        ownedCandidates,
        sharedGroupParam,
        promotedGroupIdMapRef.current
      );
      const cached = loadGroupCache(ownedMatch?.id || groupSheetId);

      // 1) Local owner/creator -> instant Admin workspace entry
      const isLocallyOwned =
        Boolean(ownedMatch && !trashSet.has(ownedMatch.id)) ||
        (cached
          ? isUserOwnerOfGroup({
              spreadsheetId: groupSheetId,
              ownedGroups: ownedCandidates,
              promotedIdMap: promotedGroupIdMapRef.current,
              groupAccess: cached.snapshot.groupAccess,
              userEmail: emailForCheck,
              userUid: authUidForCheck,
            })
          : false);

      if (isLocallyOwned) {
        const ownedId = ownedMatch?.id || groupSheetId;
        removeJoinedGroup(groupSheetId);
        const cleanedJoined = removeJoinedGroup(ownedId);
        if (mounted) setJoinedGroups(cleanedJoined);

        const cleanOwnedName =
          cleanGroupTitle(ownedMatch?.name || cached?.title || sharePayload?.groupName || '') ||
          'GRUPO';
        const adminName =
          formatShortPersonName(
            loadedBound?.displayName || loadedBound?.email || ''
          ).toUpperCase() || 'ADMINISTRADOR';
        const isPendingOwned = isLocalPendingGroupId(ownedId);
        const ownedSheetUrl = isPendingOwned
          ? null
          : ownedMatch?.webViewLink ??
            cached?.spreadsheetUrl ??
            buildDriveFileViewUrl(ownedId);

        const initialSnap: AtrilRepertoireSnapshot = cached?.snapshot ?? {
          songs: [],
          repertorios: {},
          ritmosOrder: [...DEFAULT_RITMOS_ORDER],
          groupAccess: DEFAULT_GROUP_ACCESS,
        };
        const workspaceKey = `create-group:${ownedId}`;
        activeWorkspaceKeyRef.current = workspaceKey;
        setSongs(initialSnap.songs);
        setRepertorios(initialSnap.repertorios);
        setRitmosOrder(initialSnap.ritmosOrder);
        setGroupAccess(initialSnap.groupAccess ?? DEFAULT_GROUP_ACCESS);
        setTrash(initialSnap.trash ?? []);
        setLastDriveSyncAt(getCacheLastSyncedAt(cached));
        setJoinedDevices(initialSnap.groupAccess?.joinedDevices || []);
        setBlockedDevices(initialSnap.groupAccess?.blockedDevices || []);
        setSession({
          mode: 'create-group',
          isAdmin: true,
          userName: adminName,
          workspaceName: cleanOwnedName,
          spreadsheetId: ownedId,
          spreadsheetUrl: ownedSheetUrl,
          shareInviteUrl: isPendingOwned
            ? null
            : buildGroupInviteUrl(ownedId, cleanOwnedName),
          isPublicReadOnly: Boolean(cached?.isPublicReadOnly),
          clientKey: ownedId,
        });
        setPendingSharedGroupLink(null);
        cleanSharedGroupUrlInSameTab();
        setStage('workspace');

        if (tok && !isPendingOwned && isOnlineNow && !isTabSupersededRef.current) {
          setIsSyncing(true);
          void (async () => {
            try {
              const loaded = await loadSpreadsheetSnapshot(tok, ownedId);
              if (!mounted || isTabSupersededRef.current) return;
              const perms = await listSpreadsheetPermissions(tok, ownedId).catch(() => ({
                isPublicAnyone: Boolean(cached?.isPublicReadOnly),
                users: [],
              }));
              const ownedSyncIso = new Date().toISOString();
              saveGroupCache(ownedId, {
                title: cleanOwnedName,
                spreadsheetId: ownedId,
                spreadsheetUrl: ownedSheetUrl,
                isPublicReadOnly: perms.isPublicAnyone,
                snapshot: loaded.snapshot,
                syncedSnapshot: loaded.snapshot,
                updatedAt: ownedSyncIso,
                lastSyncedAt: ownedSyncIso,
                pendingSync: false,
              });
              if (activeWorkspaceKeyRef.current === workspaceKey) {
                setSongs(loaded.snapshot.songs);
                setRepertorios(loaded.snapshot.repertorios);
                setRitmosOrder(loaded.snapshot.ritmosOrder);
                setGroupAccess(loaded.snapshot.groupAccess ?? DEFAULT_GROUP_ACCESS);
                setTrash(loaded.snapshot.trash ?? []);
                setLastDriveSyncAt(ownedSyncIso);
                setJoinedDevices(loaded.snapshot.groupAccess?.joinedDevices || []);
                setBlockedDevices(loaded.snapshot.groupAccess?.blockedDevices || []);
                setSession((prev) =>
                  prev && prev.mode === 'create-group' && prev.spreadsheetId === ownedId
                    ? { ...prev, isPublicReadOnly: perms.isPublicAnyone }
                    : prev
                );
              }
            } catch (err) {
              if (!mounted || isTabSupersededRef.current) return;
              if (isGroupDeletedError(err)) {
                evictDeletedGroupForMember(
                  ownedId,
                  'Este grupo ya no existe o fue enviado a la papelera de Google Drive.'
                );
              }
            } finally {
              if (mounted && !isTabSupersededRef.current) {
                setIsSyncing(false);
              }
            }
          })();
        }
        return true;
      }

      if (
        cached &&
        (cached.snapshot.groupAccess?.deleted ||
          cached.snapshot.groupAccess?.status === 'DELETED')
      ) {
        evictDeletedGroupForMember(groupSheetId, 'El director eliminó este grupo');
        return false;
      }

      // 2) Offline cached member workspace
      if (!isOnlineNow) {
        if (!cached) {
          setPendingSharedGroupLink(null);
          cleanSharedGroupUrlInSameTab();
          setHubError('Sin conexión a internet para abrir este grupo por primera vez.');
          return false;
        }
        const localStatus = checkGroupJoinRequestStatus(
          cached.snapshot.groupAccess,
          emailForCheck,
          devId
        );
        if (cached.lastAccessBlocked || localStatus.status === 'blocked') {
          const blockedMsg =
            localStatus.reason ??
            'Este dispositivo fue vetado por el director del grupo y no tiene acceso al repertorio.';
          const fallback = getFallbackStageForAuthState();
          if (fallback === 'hub') setHubError(blockedMsg);
          else if (fallback === 'activation') setActivationNotice(blockedMsg);
          else setAuthError(blockedMsg);
          return false;
        }
        const cleanCachedName =
          cleanGroupTitle(cached.title) ||
          cleanGroupTitle(sharePayload?.groupName || '') ||
          'GRUPO COMPARTIDO';
        const cleanInviteUrl = buildGroupInviteUrl(groupSheetId, cleanCachedName);
        if (localStatus.status === 'pending') {
          setPendingApprovalGroup({
            spreadsheetId: groupSheetId,
            groupName: cleanCachedName,
            inviteLink: cleanInviteUrl,
          });
          setPendingApprovalError(null);
          setPendingSharedGroupLink(null);
          cleanSharedGroupUrlInSameTab();
          setStage('pending-approval');
          return true;
        }
        const workspaceKey = `join-group:${groupSheetId}`;
        activeWorkspaceKeyRef.current = workspaceKey;
        setSongs(cached.snapshot.songs);
        setRepertorios(cached.snapshot.repertorios);
        setRitmosOrder(cached.snapshot.ritmosOrder);
        setGroupAccess(cached.snapshot.groupAccess ?? DEFAULT_GROUP_ACCESS);
        setTrash(cached.snapshot.trash ?? []);
        setLastDriveSyncAt(getCacheLastSyncedAt(cached));
        setJoinedDevices(cached.snapshot.groupAccess?.joinedDevices || []);
        setBlockedDevices(cached.snapshot.groupAccess?.blockedDevices || []);
        setSession({
          mode: 'join-group',
          isAdmin: false,
          userName: shortMemberName.toUpperCase(),
          workspaceName: cleanCachedName,
          spreadsheetId: groupSheetId,
          spreadsheetUrl: buildDriveFileViewUrl(groupSheetId),
          shareInviteUrl: cleanInviteUrl,
          isPublicReadOnly: true,
        });
        setPendingApprovalGroup(null);
        setPendingApprovalError(null);
        setPendingSharedGroupLink(null);
        cleanSharedGroupUrlInSameTab();
        setStage('workspace');
        return true;
      }

      // 3) Online guest opening (?g=<fileId>): require Google OAuth token only on first join;
      //    once joined + token cached or marked joined locally, do NOT re-prompt Continuar con Google on reload
      const alreadyJoined = isGroupJoinedOnDevice(groupSheetId);
      let liveGuestToken =
        tok ||
        accessTokenRef.current ||
        (await getFreshDriveAccessToken({
          emailHint: emailForCheck,
          userInitiated: false,
          verifyLive: false,
        }));

      if (!liveGuestToken && !alreadyJoined && openOptions?.requireOAuthToken !== false) {
        setPendingSharedGroupLink(sharedGroupParam);
        if (mounted) {
          stageRef.current = 'google-connect';
          setStage('google-connect');
        }
        return false;
      }

      // 4) Online: check Drive status + blockedDevices BEFORE loading or writing attendance
      try {
        setJoinSyncStatusText('Sincronizando grupo...');
        const freshCheck = await loadPublicGroupWithAutoRetry(groupSheetId, {
          forceRefresh: true,
          preferPublicFirst: true,
          clearErrorHalt: true,
          isCancelled: () => !mounted || isTabSupersededRef.current,
          onRetry: () => setJoinSyncStatusText('Sincronizando grupo...'),
        });
        setJoinSyncStatusText(null);
        if (!mounted || isTabSupersededRef.current) return false;

        const latestOwnedPool = loadOwnedGroupsCache().filter(
          (g) => !deletedGroupIdsRef.current.has(g.id)
        );
        if (
          !deletedGroupIdsRef.current.has(groupSheetId) &&
          isUserOwnerOfGroup({
            spreadsheetId: groupSheetId,
            ownedGroups: latestOwnedPool,
            promotedIdMap: promotedGroupIdMapRef.current,
            groupAccess: freshCheck.snapshot.groupAccess,
            userEmail: emailForCheck,
            userUid: authUidForCheck,
          })
        ) {
          const cleanOwnedName =
            cleanGroupTitle(freshCheck.title) ||
            cleanGroupTitle(cached?.title || '') ||
            cleanGroupTitle(sharePayload?.groupName || '') ||
            'GRUPO';
          const ownedSheetUrl = buildDriveFileViewUrl(groupSheetId);
          const ownedSummary: DriveSheetSummary = {
            id: groupSheetId,
            name: `Grupo: ${cleanOwnedName}`,
            webViewLink: ownedSheetUrl,
          };
          const nextOwned = dedupeGroupSummaries([ownedSummary, ...latestOwnedPool]);
          saveOwnedGroupsCache(nextOwned);
          setExistingGroups(nextOwned);
          setJoinedGroups(removeJoinedGroup(groupSheetId));
          const nowOwnedIso = new Date().toISOString();
          saveGroupCache(groupSheetId, {
            title: cleanOwnedName,
            spreadsheetId: groupSheetId,
            spreadsheetUrl: ownedSheetUrl,
            isPublicReadOnly: true,
            snapshot: freshCheck.snapshot,
            syncedSnapshot: freshCheck.snapshot,
            updatedAt: nowOwnedIso,
            lastSyncedAt: nowOwnedIso,
            pendingSync: false,
          });
          const adminName =
            formatShortPersonName(
              loadedBound?.displayName || loadedBound?.email || ''
            ).toUpperCase() || 'ADMINISTRADOR';
          activeWorkspaceKeyRef.current = `create-group:${groupSheetId}`;
          groupAccessGroupIdRef.current = groupSheetId;
          setSongs(freshCheck.snapshot.songs);
          setRepertorios(freshCheck.snapshot.repertorios);
          setRitmosOrder(freshCheck.snapshot.ritmosOrder);
          setGroupAccess(freshCheck.snapshot.groupAccess ?? DEFAULT_GROUP_ACCESS);
          setTrash(freshCheck.snapshot.trash ?? []);
          setLastDriveSyncAt(nowOwnedIso);
          setJoinedDevices(freshCheck.snapshot.groupAccess?.joinedDevices || []);
          setBlockedDevices(freshCheck.snapshot.groupAccess?.blockedDevices || []);
          setSession({
            mode: 'create-group',
            isAdmin: true,
            userName: adminName,
            workspaceName: cleanOwnedName,
            spreadsheetId: groupSheetId,
            spreadsheetUrl: ownedSheetUrl,
            shareInviteUrl: buildGroupInviteUrl(groupSheetId, cleanOwnedName),
            isPublicReadOnly: true,
            clientKey: groupSheetId,
          });
          setPendingSharedGroupLink(null);
          cleanSharedGroupUrlInSameTab();
          setStage('workspace');
          return true;
        }

        // Verify blockedDevices & approval status BEFORE entering or writing attendance
        const liveStatus = checkGroupJoinRequestStatus(
          freshCheck.snapshot.groupAccess,
          emailForCheck,
          devId
        );
        if (liveStatus.status === 'blocked') {
          if (cached) {
            saveGroupCache(groupSheetId, {
              ...cached,
              snapshot: freshCheck.snapshot,
              lastAccessBlocked: true,
            });
          }
          clearLocalDriveAttendanceStateForFolder(
            freshCheck.snapshot.groupAccess?.attendanceFolderId
          );
          setJoinedGroups(removeJoinedGroup(groupSheetId));
          const blockedMsg =
            liveStatus.reason ??
            'Este dispositivo fue vetado por el director del grupo y no tiene acceso al repertorio.';
          const fallback = getFallbackStageForAuthState();
          setPendingApprovalGroup(null);
          setPendingApprovalError(null);
          setPendingSharedGroupLink(null);
          cleanSharedGroupUrlInSameTab();
          if (fallback === 'hub') setHubError(blockedMsg);
          else if (fallback === 'activation') setActivationNotice(blockedMsg);
          else setAuthError(blockedMsg);
          return false;
        }

        const priorityFolderId =
          sharePayload?.attendanceFolderId ||
          freshCheck.snapshot.groupAccess?.attendanceFolderId ||
          null;
        const resolvedStatus: 'pending' | 'approved' =
          liveStatus.status === 'approved' ? 'approved' : 'pending';
        const serverJoin = await registerDeviceJoinToGroup(
          groupSheetId,
          devId,
          preferredRealName || shortMemberName,
          emailForCheck ?? undefined,
          {
            groupOwnerUid: freshCheck.snapshot.groupAccess?.ownerUid,
            snapshot: freshCheck.snapshot,
            accessToken: liveGuestToken,
            attendanceFolderId: priorityFolderId,
            authUser: activeAuthUser,
            forceRemoteWrite: Boolean(liveGuestToken),
            status: resolvedStatus,
          }
        );

        const cleanFreshName =
          cleanGroupTitle(freshCheck.title) ||
          cleanGroupTitle(cached?.title || '') ||
          cleanGroupTitle(sharePayload?.groupName || '') ||
          'GRUPO COMPARTIDO';
        const cleanInviteUrl = buildGroupInviteUrl(groupSheetId, cleanFreshName, priorityFolderId);
        const snapshotWithJoin: AtrilRepertoireSnapshot = serverJoin.entry
          ? {
              ...freshCheck.snapshot,
              groupAccess: upsertJoinedDeviceEntry(
                freshCheck.snapshot.groupAccess,
                serverJoin.entry
              ),
            }
          : freshCheck.snapshot;
        const freshSyncIso = new Date().toISOString();
        saveGroupCache(groupSheetId, {
          title: cleanFreshName,
          spreadsheetId: groupSheetId,
          spreadsheetUrl: buildDriveFileViewUrl(groupSheetId),
          isPublicReadOnly: true,
          snapshot: snapshotWithJoin,
          updatedAt: freshSyncIso,
          lastSyncedAt: freshSyncIso,
          lastAccessBlocked: false,
        });
        markGroupJoinedOnDevice(groupSheetId);
        setJoinedGroups(
          saveJoinedGroup({
            spreadsheetId: groupSheetId,
            name: cleanFreshName,
            inviteLink: cleanInviteUrl,
            lastOpenedAt: freshSyncIso,
            joined: true,
            joinedAt: cached?.updatedAt || freshSyncIso,
          })
        );

        if (resolvedStatus === 'pending') {
          pendingApprovalAutoRetryCountRef.current = 0;
          setPendingApprovalGroup({
            spreadsheetId: groupSheetId,
            groupName: cleanFreshName,
            inviteLink: cleanInviteUrl,
            attendanceFolderId: priorityFolderId,
          });
          setIsAutoSyncingPendingApproval(Boolean(serverJoin.attendanceError));
          setPendingApprovalError(serverJoin.attendanceError ?? null);
          setPendingSharedGroupLink(null);
          cleanSharedGroupUrlInSameTab();
          setStage('pending-approval');
          return true;
        }

        const workspaceKey = `join-group:${groupSheetId}`;
        activeWorkspaceKeyRef.current = workspaceKey;
        setSongs(snapshotWithJoin.songs);
        setRepertorios(snapshotWithJoin.repertorios);
        setRitmosOrder(snapshotWithJoin.ritmosOrder);
        setGroupAccess(snapshotWithJoin.groupAccess ?? DEFAULT_GROUP_ACCESS);
        setTrash(snapshotWithJoin.trash ?? []);
        setLastDriveSyncAt(freshSyncIso);
        setJoinedDevices(snapshotWithJoin.groupAccess?.joinedDevices || []);
        setBlockedDevices(snapshotWithJoin.groupAccess?.blockedDevices || []);
        setSession({
          mode: 'join-group',
          isAdmin: false,
          userName: (serverJoin.entry?.name || shortMemberName).toUpperCase(),
          workspaceName: cleanFreshName,
          spreadsheetId: groupSheetId,
          spreadsheetUrl: buildDriveFileViewUrl(groupSheetId),
          shareInviteUrl: cleanInviteUrl,
          isPublicReadOnly: true,
        });
        setWorkspaceSyncNotice(
          serverJoin.attendanceError ? { message: serverJoin.attendanceError } : null
        );
        setPendingApprovalGroup(null);
        setPendingApprovalError(null);
        setPendingSharedGroupLink(null);
        cleanSharedGroupUrlInSameTab();
        setStage('workspace');
        return true;
      } catch (err) {
        setJoinSyncStatusText(null);
        const errStatus = err instanceof GoogleWorkspaceError ? err.status : 0;
        if (isGroupDeletedError(err)) {
          haltedJoinedSyncSheetIdRef.current = groupSheetId;
          setHaltedJoinedSyncSheetId(groupSheetId);
          evictDeletedGroupForMember(groupSheetId, 'El director eliminó este grupo');
          return false;
        }
        if (cached) {
          const localStatus = checkGroupJoinRequestStatus(
            cached.snapshot.groupAccess,
            emailForCheck,
            devId
          );
          if (cached.lastAccessBlocked || localStatus.status === 'blocked') {
            const errMsg =
              err instanceof Error && err.message
                ? err.message
                : 'No se puede acceder al grupo compartido.';
            const fallback = getFallbackStageForAuthState();
            if (fallback === 'hub') setHubError(errMsg);
            else if (fallback === 'activation') setActivationNotice(errMsg);
            else setAuthError(errMsg);
            return false;
          }
          const cleanCachedName =
            cleanGroupTitle(cached.title) ||
            cleanGroupTitle(sharePayload?.groupName || '') ||
            'GRUPO COMPARTIDO';
          const cleanInviteUrl = buildGroupInviteUrl(groupSheetId, cleanCachedName);
          if (localStatus.status === 'pending') {
            setPendingApprovalGroup({
              spreadsheetId: groupSheetId,
              groupName: cleanCachedName,
              inviteLink: cleanInviteUrl,
            });
            setPendingApprovalError(null);
            setPendingSharedGroupLink(null);
            cleanSharedGroupUrlInSameTab();
            setStage('pending-approval');
            return true;
          }
          const workspaceKey = `join-group:${groupSheetId}`;
          activeWorkspaceKeyRef.current = workspaceKey;
          setSongs(cached.snapshot.songs);
          setRepertorios(cached.snapshot.repertorios);
          setRitmosOrder(cached.snapshot.ritmosOrder);
          setGroupAccess(cached.snapshot.groupAccess ?? DEFAULT_GROUP_ACCESS);
          setTrash(cached.snapshot.trash ?? []);
          setLastDriveSyncAt(getCacheLastSyncedAt(cached));
          setJoinedDevices(cached.snapshot.groupAccess?.joinedDevices || []);
          setBlockedDevices(cached.snapshot.groupAccess?.blockedDevices || []);
          setSession({
            mode: 'join-group',
            isAdmin: false,
            userName: shortMemberName.toUpperCase(),
            workspaceName: cleanCachedName,
            spreadsheetId: groupSheetId,
            spreadsheetUrl: buildDriveFileViewUrl(groupSheetId),
            shareInviteUrl: cleanInviteUrl,
            isPublicReadOnly: true,
          });
          setPendingApprovalGroup(null);
          setPendingApprovalError(null);
          setPendingSharedGroupLink(null);
          cleanSharedGroupUrlInSameTab();
          setStage('workspace');
          return true;
        }
        const clearNoticeMessage =
          err instanceof Error && err.message
            ? err.message
            : 'No se pudo abrir el repertorio del grupo.';
        const fallback = getFallbackStageForAuthState();
        setPendingSharedGroupLink(null);
        cleanSharedGroupUrlInSameTab();
        setStage(fallback);
        if (fallback === 'hub') setHubError(clearNoticeMessage);
        else if (fallback === 'activation') setActivationNotice(clearNoticeMessage);
        else setAuthError(clearNoticeMessage);
        return false;
      }
    };

    const bootstrap = async () => {
      try {
        let redirectOutcome: Awaited<ReturnType<typeof consumeRedirectAuthResult>> = null;
        let redirectAuthError: string | null = null;
        try {
          redirectOutcome = await consumeRedirectAuthResult();
        } catch (err) {
          redirectAuthError =
            err instanceof Error
              ? err.message
              : 'No se pudo completar el inicio de sesión con Google.';
        }

        const [{ deviceId: devId }, loadedBound, savedActivation] = await Promise.all([
          getOrCreateDeviceIdentity(),
          loadBoundGoogleAccount(),
          loadSavedActivationAsync(),
          hydrateStorageFromIdb().catch(() => {}),
        ]);
        if (!mounted) return;
        deviceIdRef.current = devId;
        setDeviceId(devId);
        setBoundAccount(loadedBound);
        setExistingGroups(loadOwnedGroupsCache());
        setJoinedGroups(loadJoinedGroups());
        if (redirectAuthError) {
          setAuthError(redirectAuthError);
        }

        const params = new URLSearchParams(window.location.search);
        const isAutostartPreview = params.get('autostart') === '1';
        const sharedGroupParam =
          params.get('g') ||
          params.get('grupo') ||
          params.get('sheetId') ||
          params.get('d') ||
          params.get('token');
        if (sharedGroupParam) {
          setPendingSharedGroupLink(sharedGroupParam);
        }

      if (isAutostartPreview) {
        const demoSnap: AtrilRepertoireSnapshot = {
          songs: [...SEED_SONGS],
          repertorios: cloneDefaultRepertoires(),
          ritmosOrder: [...DEFAULT_RITMOS_ORDER],
        };
        demoSnapshotsRef.current.personal = demoSnap;
        setSongs(demoSnap.songs);
        setRepertorios(demoSnap.repertorios);
        setRitmosOrder(demoSnap.ritmosOrder);
        setSession({
          mode: 'personal',
          isAdmin: true,
          userName: 'MÚSICO',
          workspaceName: 'Mi Repertorio',
          spreadsheetId: null,
          spreadsheetUrl: null,
          shareInviteUrl: null,
          isPublicReadOnly: false,
          isDemo: true,
        });
        setStage('hub');
        return;
      }

      const hydratedUser = await waitForAuthReady(1500);
      if (!mounted) return;
      const currentAuthUser = redirectOutcome?.user ?? hydratedUser ?? getCurrentAuthUser();

      const checkLocalOfflineLicense = async (emailToVerify: string): Promise<boolean> => {
        if (!savedActivation?.activated || savedActivation.deviceId !== devId) return false;
        const savedEmail = (savedActivation.email || '').trim().toLowerCase();
        const normTarget = emailToVerify.trim().toLowerCase();
        if (!normTarget) return false;
        if (savedEmail && savedEmail !== normTarget) return false;
        const check = await verifyDeviceCodeForAccountAndDevice({
          enteredCode: savedActivation.requestCode,
          email: normTarget,
          deviceId: devId,
        });
        return check.valid;
      };

      const validateLicenseBeforeSharedGroupOpen = async (
        targetEmail: string,
        pendingLink: string
      ): Promise<boolean> => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          return true;
        }
        const storedCode = normalizeActivationCode(
          savedActivation?.codigo || savedActivation?.requestCode || ''
        );
        if (!storedCode) return true;

        const result = await verifyLicenseViaAppsScript({
          code: storedCode,
          minIntervalMs: 0,
        });
        if (!mounted) return false;
        if (result.outcome !== 'revoked') {
          return true;
        }

        clearActivationRecord();
        isActivatedRef.current = false;
        setIsActivated(false);
        setPendingSharedGroupLink(pendingLink);
        const serverReason =
          result.reason ||
          'Tu código de activación fue eliminado o revocado por el administrador.';
        setGeneratedCode((prev) => prev || storedCode);
        if (targetEmail) {
          setPendingEmail(targetEmail);
          setActivationNotice(serverReason);
          setStage('activation');
        } else {
          setActivationNotice(serverReason);
          setAuthError(serverReason);
          setStage('google-connect');
        }
        return false;
      };

      // 1) Returning from signInWithRedirect OAuth flow
      if (redirectOutcome?.user) {
        const signedEmail = (redirectOutcome.user.email || '').trim().toLowerCase();
        if (
          loadedBound &&
          signedEmail &&
          signedEmail !== loadedBound.email.toLowerCase()
        ) {
          const lockedMsg = getLockedAccountMessage(loadedBound.email);
          await logoutGoogle().catch(() => {});
          if (!mounted) return;
          setGoogleUser(null);
          setAccessToken(null);
          setAuthError(lockedMsg);
          setHubError(lockedMsg);
          setStage(savedActivation?.activated ? 'hub' : 'google-connect');
          return;
        }

        if (signedEmail) {
          const devCode = await deriveDeviceCode(signedEmail, devId);
          saveLastRequestCode(devCode);
          if (!mounted) return;
          setGeneratedCode(devCode);
          setPendingEmail(signedEmail);

          const hasValidOfflineLicense = await checkLocalOfflineLicense(signedEmail);
          const tok = redirectOutcome.accessToken;

          setGoogleUser(redirectOutcome.user);
          setAccessToken(tok);

          if (hasValidOfflineLicense) {
            let activeBound = loadedBound;
            if (!activeBound) {
              activeBound = {
                email: signedEmail,
                displayName: redirectOutcome.user.displayName || signedEmail,
                boundAt: new Date().toISOString(),
              };
              await saveBoundGoogleAccount(activeBound);
              if (mounted) setBoundAccount(activeBound);
            }
            isActivatedRef.current = true;
            if (mounted) setIsActivated(true);
            if (tok && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
              try {
                const driveGroups = await listUserGroupSpreadsheets(tok);
                const cachedOwned = loadOwnedGroupsCache();
                const driveIds = new Set(driveGroups.map((g) => g.id));
                for (const cachedG of cachedOwned) {
                  if (
                    !isLocalPendingGroupId(cachedG.id) &&
                    !cachedG.id.startsWith('demo-group') &&
                    !driveIds.has(cachedG.id)
                  ) {
                    evictDeletedOwnedGroup(cachedG.id);
                  }
                }
                const groupMap = new Map<string, DriveSheetSummary>();
                for (const g of loadOwnedGroupsCache()) {
                  if (isLocalPendingGroupId(g.id)) groupMap.set(g.id, g);
                }
                for (const g of driveGroups) groupMap.set(g.id, g);
                const groups = Array.from(groupMap.values());
                if (mounted) setExistingGroups(groups);
                saveOwnedGroupsCache(groups);
              } catch {
                // Keep cached groups offline
              }
            }
            if (sharedGroupParam) {
              const licenseValid = await validateLicenseBeforeSharedGroupOpen(
                signedEmail,
                sharedGroupParam
              );
              if (!licenseValid) {
                return;
              }
              setInitialWorkspaceNav(null);
              const def = defaultWorkspaceNavState();
              workspaceNavRef.current = def;
              setWorkspaceNavState(def);
              if (
                await tryOpenPendingSharedGroup(sharedGroupParam, devId, activeBound, tok, {
                  requireOAuthToken: true,
                  authUserOverride: redirectOutcome.user,
                })
              ) {
                return;
              }
              if (pendingSharedGroupRef.current && stageRef.current === 'google-connect') {
                return;
              }
            }
            if (mounted) setStage('hub');
            void revalidateLocalLicenseInBackground('startup');
            return;
          }

          isActivatedRef.current = false;
          setIsActivated(false);
          if (sharedGroupParam) {
            setInitialWorkspaceNav(null);
            const def = defaultWorkspaceNavState();
            workspaceNavRef.current = def;
            setWorkspaceNavState(def);
            if (
              await tryOpenPendingSharedGroup(sharedGroupParam, devId, loadedBound, tok, {
                requireOAuthToken: true,
                authUserOverride: redirectOutcome.user,
              })
            ) {
              return;
            }
            if (pendingSharedGroupRef.current && stageRef.current === 'google-connect') {
              return;
            }
          }
          setStage('activation');
          return;
        }
      }

      // 2) Normal boot: 100 % offline validation of local license bound to (boundEmail + deviceId)
      const activationEmail = (loadedBound?.email || savedActivation?.email || '')
        .trim()
        .toLowerCase();
      if (activationEmail && (await checkLocalOfflineLicense(activationEmail))) {
        const effectiveBound: BoundGoogleAccount = loadedBound ?? {
          email: activationEmail,
          displayName: activationEmail,
          boundAt: savedActivation?.activatedAt || new Date().toISOString(),
        };
        if (!loadedBound) {
          await saveBoundGoogleAccount(effectiveBound);
          if (mounted) setBoundAccount(effectiveBound);
        }
        const devCode = await deriveDeviceCode(activationEmail, devId);
        saveLastRequestCode(devCode);
        if (!mounted) return;
        setGeneratedCode(devCode);
        setPendingEmail(activationEmail);
        isActivatedRef.current = true;
        setIsActivated(true);

        if (!isDriveLinkedFlag()) {
          setDriveLinkedFlag(true, activationEmail);
        }

        const cachedTok = await loadCachedDriveTokenAsync(activationEmail);
        if (cachedTok && mounted) {
          accessTokenRef.current = cachedTok;
          setAccessToken(cachedTok);
        }
        if (currentAuthUser && mounted) {
          setGoogleUser(currentAuthUser);
        }

        if (sharedGroupParam) {
          const licenseValid = await validateLicenseBeforeSharedGroupOpen(
            activationEmail,
            sharedGroupParam
          );
          if (!licenseValid) {
            return;
          }
          setInitialWorkspaceNav(null);
          const def = defaultWorkspaceNavState();
          workspaceNavRef.current = def;
          setWorkspaceNavState(def);
          const pendingPayload = extractShareGroupPayload(sharedGroupParam);
          const alreadyJoinedPending = pendingPayload?.spreadsheetId
            ? isGroupJoinedOnDevice(pendingPayload.spreadsheetId)
            : false;
          if (
            await tryOpenPendingSharedGroup(sharedGroupParam, devId, effectiveBound, cachedTok, {
              requireOAuthToken: !alreadyJoinedPending,
              authUserOverride: currentAuthUser,
            })
          ) {
            return;
          }
          if (pendingSharedGroupRef.current && stageRef.current === 'google-connect') {
            return;
          }
        }

        // Restore last opened workspace / song / screen unless opened with an invite link (?g=...)
        if (!sharedGroupParam) {
          const savedNav = loadLastNavigation();
          if (savedNav && savedNav.stage === 'workspace') {
            const restoredWsNav: WorkspaceNavigationState = {
              view: savedNav.view && savedNav.view !== 'creador' ? savedNav.view : 'generos',
              activeContextMode: savedNav.activeContextMode || 'generos',
              activeGenero: savedNav.activeGenero || '',
              activeRitmo: savedNav.activeRitmo || '',
              activeRepertorio: savedNav.activeRepertorio || 'rep1',
              activeSongId: savedNav.activeSongId || '',
              currentPlayingIndex: savedNav.currentPlayingIndex ?? -1,
              modal: 'none',
            };

            if (savedNav.mode === 'personal' && loadPersonalCache()) {
              setInitialWorkspaceNav(restoredWsNav);
              workspaceNavRef.current = restoredWsNav;
              setWorkspaceNavState(restoredWsNav);
              await openPersonalRef.current();
              void revalidateLocalLicenseInBackground('startup');
              return;
            }

            const targetId = (savedNav.spreadsheetId || '').trim();
            const trashSet = new Set([
              ...deletedGroupIdsRef.current,
              ...loadPendingTrashGroupIds(),
            ]);
            if (targetId && !trashSet.has(targetId)) {
              if (savedNav.mode === 'create-group') {
                const owned = loadOwnedGroupsCache().find((g) => g.id === targetId);
                const cachedGrp = loadGroupCache(targetId);
                if (owned || cachedGrp) {
                  setInitialWorkspaceNav(restoredWsNav);
                  workspaceNavRef.current = restoredWsNav;
                  setWorkspaceNavState(restoredWsNav);
                  await openExistingGroupRef.current(
                    owned || {
                      id: targetId,
                      name: `Grupo: ${savedNav.workspaceName || cachedGrp?.title || 'GRUPO'}`,
                      webViewLink: cachedGrp?.spreadsheetUrl || undefined,
                    }
                  );
                  void revalidateLocalLicenseInBackground('startup');
                  return;
                }
              } else if (savedNav.mode === 'join-group') {
                const savedJoined = loadJoinedGroups().find((g) => g.spreadsheetId === targetId);
                const cachedGrp = loadGroupCache(targetId);
                if ((savedJoined || cachedGrp) && !cachedGrp?.lastAccessBlocked) {
                  setInitialWorkspaceNav(restoredWsNav);
                  workspaceNavRef.current = restoredWsNav;
                  setWorkspaceNavState(restoredWsNav);
                  if (
                    await tryOpenPendingSharedGroup(targetId, devId, effectiveBound, cachedTok, {
                      requireOAuthToken: false,
                      authUserOverride: currentAuthUser,
                    })
                  ) {
                    void revalidateLocalLicenseInBackground('startup');
                    return;
                  }
                }
              }
            }
          }
        }

        if (mounted) setStage('hub');
        void revalidateLocalLicenseInBackground('startup');
        return;
      }

      if (savedActivation?.activated && savedActivation.deviceId !== devId) {
        clearActivationRecord();
      }

      // 3) Unactivated guest opening shared group (?g=...) or resuming a joined group without license sheet
      const guestEmailHint = (
        currentAuthUser?.email ||
        loadedBound?.email ||
        getStoredDriveUserEmail() ||
        ''
      )
        .trim()
        .toLowerCase() || null;
      const guestTokenHint = await loadCachedDriveTokenAsync(guestEmailHint);
      if (guestTokenHint && mounted) {
        accessTokenRef.current = guestTokenHint;
        setAccessToken(guestTokenHint);
      }
      if (currentAuthUser && mounted) {
        setGoogleUser(currentAuthUser);
      }

      if (sharedGroupParam) {
        const pendingPayload = extractShareGroupPayload(sharedGroupParam);
        const pendingGroupId = pendingPayload?.spreadsheetId ?? null;
        const alreadyJoinedPending = pendingGroupId
          ? isGroupJoinedOnDevice(pendingGroupId)
          : false;
        isActivatedRef.current = false;
        setIsActivated(false);
        if (alreadyJoinedPending || guestTokenHint || currentAuthUser) {
          setInitialWorkspaceNav(null);
          const def = defaultWorkspaceNavState();
          workspaceNavRef.current = def;
          setWorkspaceNavState(def);
          if (
            await tryOpenPendingSharedGroup(
              sharedGroupParam,
              devId,
              loadedBound,
              guestTokenHint,
              {
                requireOAuthToken: !alreadyJoinedPending && !guestTokenHint,
                authUserOverride: currentAuthUser,
              }
            )
          ) {
            return;
          }
          if (pendingSharedGroupRef.current && stageRef.current === 'google-connect') {
            return;
          }
        } else {
          setPendingSharedGroupLink(sharedGroupParam);
          setStage('google-connect');
          return;
        }
      } else {
        const savedNav = loadLastNavigation();
        const trashSet = new Set([
          ...deletedGroupIdsRef.current,
          ...loadPendingTrashGroupIds(),
        ]);
        if (
          savedNav &&
          savedNav.stage === 'workspace' &&
          savedNav.mode === 'join-group' &&
          savedNav.spreadsheetId &&
          !trashSet.has(savedNav.spreadsheetId)
        ) {
          const targetId = savedNav.spreadsheetId.trim();
          const cachedGrp = loadGroupCache(targetId);
          if ((isGroupJoinedOnDevice(targetId) || cachedGrp) && !cachedGrp?.lastAccessBlocked) {
            const restoredWsNav: WorkspaceNavigationState = {
              view: savedNav.view && savedNav.view !== 'creador' ? savedNav.view : 'generos',
              activeContextMode: savedNav.activeContextMode || 'generos',
              activeGenero: savedNav.activeGenero || '',
              activeRitmo: savedNav.activeRitmo || '',
              activeRepertorio: savedNav.activeRepertorio || 'rep1',
              activeSongId: savedNav.activeSongId || '',
              currentPlayingIndex: savedNav.currentPlayingIndex ?? -1,
              modal: 'none',
            };
            setInitialWorkspaceNav(restoredWsNav);
            workspaceNavRef.current = restoredWsNav;
            setWorkspaceNavState(restoredWsNav);
            if (
              await tryOpenPendingSharedGroup(targetId, devId, loadedBound, guestTokenHint, {
                requireOAuthToken: false,
                authUserOverride: currentAuthUser,
              })
            ) {
              return;
            }
          }
        }
      }

      // 4) Bound Google account exists without active license -> activation screen
      if (loadedBound?.email) {
        const devCode = await deriveDeviceCode(loadedBound.email, devId);
        saveLastRequestCode(devCode);
        if (!mounted) return;
        setGeneratedCode(devCode);
        setPendingEmail(loadedBound.email);
        isActivatedRef.current = false;
        setIsActivated(false);
        setStage('activation');
        return;
      }

      // 5) Fresh device without active license -> Google connect screen
      if (mounted) {
        isActivatedRef.current = false;
        setIsActivated(false);
        setStage('google-connect');
      }
      } catch {
        if (mounted) {
          const fallbackBound = getBoundGoogleAccount();
          const fallbackAct = loadSavedActivation();
          setIsActivated(Boolean(fallbackAct?.activated));
          setStage(
            fallbackAct?.activated
              ? 'hub'
              : fallbackBound?.email
                ? 'activation'
                : 'google-connect'
          );
        }
      }
    };

    void bootstrap().catch(() => {});
    return () => {
      mounted = false;
      unsubscribeAuth();
      if (rateLimitBackoffTimerRef.current) {
        clearTimeout(rateLimitBackoffTimerRef.current);
        rateLimitBackoffTimerRef.current = null;
      }
      if (reconnectRetryTimerRef.current) {
        clearTimeout(reconnectRetryTimerRef.current);
        reconnectRetryTimerRef.current = null;
      }
    };
  }, [registerDeviceJoinToGroup, cleanSharedGroupUrlInSameTab, evictDeletedGroupForMember]);

  const applySnapshot = (
    snapshot: AtrilRepertoireSnapshot,
    syncMeta?: { lastSyncedAt?: string | null }
  ) => {
    setSongs(snapshot.songs);
    setRepertorios(snapshot.repertorios);
    setRitmosOrder(snapshot.ritmosOrder);
    setGroupAccess(snapshot.groupAccess ?? DEFAULT_GROUP_ACCESS);
    setTrash(snapshot.trash ?? []);
    if (syncMeta && syncMeta.lastSyncedAt !== undefined) {
      setLastDriveSyncAt(syncMeta.lastSyncedAt);
    }
  };

  const persistSnapshotToCache = (
    targetSession: WorkspaceSession | null,
    snapshot: AtrilRepertoireSnapshot,
    pendingSync = false,
    syncedBaseline?: AtrilRepertoireSnapshot,
    syncedAtIso?: string | null
  ) => {
    if (!targetSession) return;
    if (targetSession.isDemo) {
      const demoKey =
        targetSession.mode === 'personal'
          ? 'personal'
          : `group:${targetSession.spreadsheetId || targetSession.workspaceName}`;
      demoSnapshotsRef.current[demoKey] = snapshot;
      return;
    }
    const now = new Date().toISOString();
    if (targetSession.mode === 'personal') {
      const existing = loadPersonalCache();
      const nextLastSyncedAt = pendingSync
        ? existing?.lastSyncedAt
        : syncedAtIso ?? (targetSession.spreadsheetId ? now : existing?.lastSyncedAt);
      savePersonalCache({
        title: targetSession.workspaceName || 'Mi Repertorio',
        spreadsheetId: targetSession.spreadsheetId,
        spreadsheetUrl: targetSession.spreadsheetUrl,
        snapshot,
        syncedSnapshot: pendingSync
          ? existing?.syncedSnapshot
          : (syncedBaseline ?? snapshot),
        updatedAt: now,
        lastSyncedAt: nextLastSyncedAt,
        pendingSync,
      });
      if (!pendingSync && nextLastSyncedAt && sessionRef.current?.mode === 'personal') {
        setLastDriveSyncAt(nextLastSyncedAt);
      }
    } else if (targetSession.spreadsheetId) {
      const existing = loadGroupCache(targetSession.spreadsheetId);
      const isPendingDrive = isLocalPendingGroupId(targetSession.spreadsheetId);
      const nextLastSyncedAt =
        pendingSync || isPendingDrive
          ? existing?.lastSyncedAt
          : syncedAtIso ?? now;
      saveGroupCache(targetSession.spreadsheetId, {
        title: targetSession.workspaceName,
        spreadsheetId: targetSession.spreadsheetId,
        spreadsheetUrl: targetSession.spreadsheetUrl,
        isPublicReadOnly: targetSession.isPublicReadOnly,
        snapshot,
        syncedSnapshot: pendingSync
          ? existing?.syncedSnapshot
          : (syncedBaseline ?? snapshot),
        updatedAt: now,
        lastSyncedAt: nextLastSyncedAt,
        pendingSync: targetSession.mode === 'create-group' ? pendingSync : false,
        lastAccessBlocked: false,
      });
      if (
        !pendingSync &&
        !isPendingDrive &&
        nextLastSyncedAt &&
        sessionRef.current?.spreadsheetId === targetSession.spreadsheetId
      ) {
        setLastDriveSyncAt(nextLastSyncedAt);
      }
    }
  };

  const promoteLocalGroupToDriveSingleFlight = useCallback(
    async (params: {
      token: string;
      localId: string | null | undefined;
      groupName: string;
      snapshot: AtrilRepertoireSnapshot;
      deletedSongBackup?: Song;
      skipExistingSearch?: boolean;
    }): Promise<{
      sheet: DriveSheetSummary;
      resolvedSnapshot: AtrilRepertoireSnapshot;
      isPublicReadOnly: boolean;
    }> => {
      const cleanName = cleanGroupTitle(params.groupName) || 'MI BANDA';
      const localId = (params.localId || '').trim();
      const mappedId = localId ? promotedGroupIdMapRef.current[localId] : undefined;

      if (mappedId && !isLocalPendingGroupId(mappedId)) {
        await saveSpreadsheetSnapshot(
          params.token,
          mappedId,
          params.snapshot,
          params.deletedSongBackup
        );
        const existingSheet = loadOwnedGroupsCache().find((g) => g.id === mappedId) ?? {
          id: mappedId,
          name: `Grupo: ${cleanName}`,
          webViewLink: buildDriveFileViewUrl(mappedId),
        };
        const existingCache = loadGroupCache(mappedId);
        const isPublic = Boolean(existingCache?.isPublicReadOnly);
        const nowPromoIso = new Date().toISOString();
        saveGroupCache(mappedId, {
          title: cleanName,
          spreadsheetId: mappedId,
          spreadsheetUrl:
            existingSheet.webViewLink ?? buildDriveFileViewUrl(mappedId),
          isPublicReadOnly: isPublic,
          snapshot: params.snapshot,
          syncedSnapshot: params.snapshot,
          updatedAt: nowPromoIso,
          lastSyncedAt: nowPromoIso,
          pendingSync: false,
        });
        return {
          sheet: existingSheet,
          resolvedSnapshot: params.snapshot,
          isPublicReadOnly: isPublic,
        };
      }

      const lockKey = localId ? `id:${localId}` : `name:${cleanName}`;
      const existingInFlight = inFlightGroupPromotionsRef.current.get(lockKey);
      if (existingInFlight) {
        const sheet = await existingInFlight;
        await saveSpreadsheetSnapshot(
          params.token,
          sheet.id,
          params.snapshot,
          params.deletedSongBackup
        );
        const existingCache = loadGroupCache(sheet.id);
        const isPublic = Boolean(existingCache?.isPublicReadOnly);
        const nowInFlightIso = new Date().toISOString();
        saveGroupCache(sheet.id, {
          title: cleanName,
          spreadsheetId: sheet.id,
          spreadsheetUrl:
            sheet.webViewLink ?? buildDriveFileViewUrl(sheet.id),
          isPublicReadOnly: isPublic,
          snapshot: params.snapshot,
          syncedSnapshot: params.snapshot,
          updatedAt: nowInFlightIso,
          lastSyncedAt: nowInFlightIso,
          pendingSync: false,
        });
        return { sheet, resolvedSnapshot: params.snapshot, isPublicReadOnly: isPublic };
      }

      let resolvedSnapshot = params.snapshot;
      let isPublicReadOnly = false;

      const promotionPromise = (async (): Promise<DriveSheetSummary> => {
        const { sheet, createdNew } = await findOrCreateGroupSpreadsheet(
          params.token,
          cleanName,
          params.snapshot,
          { skipExistingSearch: params.skipExistingSearch }
        );
        const sheetUrl =
          sheet.webViewLink ?? buildDriveFileViewUrl(sheet.id);

        if (createdNew) {
          if (sheet.attendanceFolderId) {
            resolvedSnapshot = {
              ...resolvedSnapshot,
              groupAccess: {
                ...(resolvedSnapshot.groupAccess ?? DEFAULT_GROUP_ACCESS),
                attendanceFolderId: sheet.attendanceFolderId,
              },
            };
          }
          if (params.deletedSongBackup) {
            await saveSpreadsheetSnapshot(
              params.token,
              sheet.id,
              resolvedSnapshot,
              params.deletedSongBackup
            );
          }
        } else {
          const loaded = await loadSpreadsheetSnapshot(params.token, sheet.id);
          const localCache = localId ? loadGroupCache(localId) : loadGroupCache(sheet.id);
          const { merged, needsCloudPush } = reconcileAtrilSnapshots({
            base: localCache?.syncedSnapshot,
            local: params.snapshot,
            cloud: loaded.snapshot,
            hasLocalPendingChanges: true,
          });
          resolvedSnapshot = merged;
          let pushAttendanceUpdate = false;
          if (!resolvedSnapshot.groupAccess?.attendanceFolderId) {
            const ensuredFolderId = await ensureGroupAttendanceFolder(
              params.token,
              cleanName,
              null
            ).catch(() => '');
            if (ensuredFolderId) {
              resolvedSnapshot = {
                ...resolvedSnapshot,
                groupAccess: {
                  ...(resolvedSnapshot.groupAccess ?? DEFAULT_GROUP_ACCESS),
                  attendanceFolderId: ensuredFolderId,
                },
              };
              pushAttendanceUpdate = true;
            }
          }
          if (needsCloudPush || pushAttendanceUpdate || params.deletedSongBackup) {
            await saveSpreadsheetSnapshot(
              params.token,
              sheet.id,
              resolvedSnapshot,
              params.deletedSongBackup
            );
          }
        }

        let resolvedAttendanceFolderId = (
          resolvedSnapshot.groupAccess?.attendanceFolderId ??
          sheet.attendanceFolderId ??
          ''
        ).trim();
        let attendancePermConfirmed = false;
        try {
          if (!resolvedAttendanceFolderId) {
            resolvedAttendanceFolderId = await ensureGroupAttendanceFolder(
              params.token,
              cleanName,
              null,
              { requirePublicPermission: true }
            );
            if (resolvedAttendanceFolderId) {
              resolvedSnapshot = {
                ...resolvedSnapshot,
                groupAccess: {
                  ...(resolvedSnapshot.groupAccess ?? DEFAULT_GROUP_ACCESS),
                  attendanceFolderId: resolvedAttendanceFolderId,
                },
              };
              await saveSpreadsheetSnapshot(
                params.token,
                sheet.id,
                resolvedSnapshot
              );
              attendancePermConfirmed = true;
            }
          } else {
            attendancePermConfirmed = await grantAnyoneWriterPermission(
              params.token,
              resolvedAttendanceFolderId,
              { throwOnError: true }
            );
          }
        } catch (permErr) {
          attendancePermConfirmed = false;
          console.error(
            '[ATRIL Asistencia Drive] No se confirmó permiso anyone/writer (HTTP 200) en la carpeta de asistencia antes de habilitar enlace público:',
            {
              groupSheetId: sheet.id,
              attendanceFolderId: resolvedAttendanceFolderId,
              status: permErr instanceof GoogleWorkspaceError ? permErr.status : undefined,
              error: permErr instanceof Error ? permErr.message : String(permErr),
            }
          );
          setShareAccessError(
            permErr instanceof Error && permErr.message
              ? `No se habilitó el enlace público porque falló el permiso de la carpeta de asistencia: ${permErr.message}`
              : 'No se habilitó el enlace público porque no se confirmó permiso de escritura en la carpeta de asistencia.'
          );
        }

        if (attendancePermConfirmed) {
          try {
            await enableGroupLinkSharing(params.token, sheet.id);
            isPublicReadOnly = true;
          } catch {
            const perms = await listSpreadsheetPermissions(params.token, sheet.id).catch(() => ({
              isPublicAnyone: false,
              users: [],
            }));
            isPublicReadOnly = perms.isPublicAnyone;
          }
        } else {
          isPublicReadOnly = false;
        }

        if (localId) {
          const latestLocalDuringPromo = loadGroupCache(localId);
          if (
            latestLocalDuringPromo &&
            !areSnapshotsEqual(latestLocalDuringPromo.snapshot, resolvedSnapshot) &&
            !deletedGroupIdsRef.current.has(localId) &&
            !deletedGroupIdsRef.current.has(sheet.id) &&
            !loadPendingTrashGroupIds().includes(sheet.id)
          ) {
            resolvedSnapshot = {
              ...latestLocalDuringPromo.snapshot,
              groupAccess: latestLocalDuringPromo.snapshot.groupAccess ?? DEFAULT_GROUP_ACCESS,
            };
            await saveSpreadsheetSnapshot(params.token, sheet.id, resolvedSnapshot);
          }

          promotedGroupIdMapRef.current[localId] = sheet.id;
          removeGroupCache(localId);
          try {
            const oldKey = getGlobalSingerStorageKey({
              mode: 'create-group',
              spreadsheetId: localId,
            });
            const newKey = getGlobalSingerStorageKey({
              mode: 'create-group',
              spreadsheetId: sheet.id,
            });
            const prevSinger = localStorage.getItem(oldKey);
            const prevOrder = localStorage.getItem(`${oldKey}__singers_order`);
            if (prevSinger) localStorage.setItem(newKey, prevSinger);
            if (prevOrder) localStorage.setItem(`${newKey}__singers_order`, prevOrder);
            localStorage.removeItem(oldKey);
            localStorage.removeItem(`${oldKey}__singers_order`);
          } catch {
            // ignore
          }
        }

        const pendingTrashNow = loadPendingTrashGroupIds();
        if (
          (localId && (deletedGroupIdsRef.current.has(localId) || pendingTrashNow.includes(localId))) ||
          deletedGroupIdsRef.current.has(sheet.id) ||
          pendingTrashNow.includes(sheet.id)
        ) {
          deletedGroupIdsRef.current.add(sheet.id);
          addPendingTrashGroupId(sheet.id, { groupName: cleanName });
          void trashDriveSpreadsheet(params.token, sheet.id, {
            groupName: cleanName,
            skipAttendanceFolder: true,
          })
            .then(() => removePendingTrashGroupId(sheet.id))
            .catch(() => {});
          return sheet;
        }

        const promoSyncIso = new Date().toISOString();
        saveGroupCache(sheet.id, {
          title: cleanName,
          spreadsheetId: sheet.id,
          spreadsheetUrl: sheetUrl,
          isPublicReadOnly,
          snapshot: resolvedSnapshot,
          syncedSnapshot: resolvedSnapshot,
          updatedAt: promoSyncIso,
          lastSyncedAt: promoSyncIso,
          pendingSync: false,
        });

        const trashBlocked = new Set([
          ...deletedGroupIdsRef.current,
          ...loadPendingTrashGroupIds(),
        ]);
        const updatedOwned = dedupeGroupSummaries([
          sheet,
          ...loadOwnedGroupsCache().filter(
            (g) => g.id !== localId && g.id !== sheet.id && !trashBlocked.has(g.id)
          ),
        ]);
        setExistingGroups(updatedOwned);
        saveOwnedGroupsCache(updatedOwned);

        if (
          activeWorkspaceKeyRef.current === `create-group:${localId}` ||
          activeWorkspaceKeyRef.current === `create-group:${sheet.id}`
        ) {
          activeWorkspaceKeyRef.current = `create-group:${sheet.id}`;
          if (resolvedSnapshot.groupAccess) {
            setGroupAccess(resolvedSnapshot.groupAccess);
          }
          setSession((prev) =>
            prev &&
            prev.mode === 'create-group' &&
            (prev.spreadsheetId === localId || prev.spreadsheetId === sheet.id)
              ? {
                  ...prev,
                  spreadsheetId: sheet.id,
                  spreadsheetUrl: sheetUrl,
                  shareInviteUrl: buildGroupInviteUrl(sheet.id, cleanName),
                  isPublicReadOnly,
                  clientKey: prev.clientKey ?? (localId || sheet.id),
                }
              : prev
          );
          if (!isPublicReadOnly && !resolvedSnapshot.groupAccess?.restrictedToMembers) {
            setWorkspaceSyncNotice({
              message:
                'El grupo se creó en Drive, pero aún no se pudo activar el enlace público ("Cualquier persona con el enlace"). Abre Compartir para activarlo.',
            });
          }
        }

        return sheet;
      })();

      inFlightGroupPromotionsRef.current.set(lockKey, promotionPromise);
      try {
        const sheet = await promotionPromise;
        return { sheet, resolvedSnapshot, isPublicReadOnly };
      } finally {
        inFlightGroupPromotionsRef.current.delete(lockKey);
      }
    },
    []
  );

  const migratePendingLocalWorkspacesToDrive = useCallback(
    async (
      token: string,
      liveAuthUser: User | null,
      activeDeviceId: string,
      options?: {
        syncAllCachedGroups?: boolean;
        syncPersonal?: boolean;
        verifyDriveFileStatuses?: boolean;
      }
    ) => {
      const pauseBetweenSheets = (ms = 220) =>
        new Promise<void>((resolve) => setTimeout(resolve, ms));
      const syncAllCachedGroups = Boolean(options?.syncAllCachedGroups);
      const syncPersonal = Boolean(options?.syncPersonal);
      const verifyDriveFileStatuses = Boolean(
        options?.verifyDriveFileStatuses || options?.syncAllCachedGroups
      );

      // 0) Flush any offline-queued Drive group deletions first
      const pendingTrashIds = loadPendingTrashGroupIds();
      const remainingTrashIds = new Set<string>(deletedGroupIdsRef.current);
      for (const trashId of pendingTrashIds) {
        if (isLocalPendingGroupId(trashId)) {
          removePendingTrashGroupId(trashId);
          continue;
        }
        try {
          const trashMeta = loadPendingTrashGroupMeta(trashId);
          await trashDriveSpreadsheet(token, trashId, {
            groupName: trashMeta?.groupName,
            skipAttendanceFolder: true,
          });
          removePendingTrashGroupId(trashId);
          remainingTrashIds.add(trashId);
        } catch (err) {
          remainingTrashIds.add(trashId);
          if (err instanceof GoogleWorkspaceError && err.status === 429) {
            throw err;
          }
          if (
            err instanceof GoogleWorkspaceError &&
            (err.status === 403 || err.status === 404 || err.status === 410)
          ) {
            removePendingTrashGroupId(trashId);
            console.warn(
              `[ATRIL Drive] Eliminación pendiente omitida (${err.status}): ${trashId}`
            );
          }
        }
      }

      // 1) Personal workspace: lazy-sync only if missing Drive link, has local pending changes, or explicit sync
      const personalCached = loadPersonalCache();
      if (
        personalCached &&
        (syncAllCachedGroups ||
          syncPersonal ||
          !personalCached.spreadsheetId ||
          Boolean(personalCached.pendingSync))
      ) {
        try {
          let targetSheetId = personalCached.spreadsheetId;
          let targetSheetUrl = personalCached.spreadsheetUrl;
          let mergedPersonal = personalCached.snapshot;

          if (!targetSheetId) {
            const { sheet, createdNew } = await findOrCreatePersonalSpreadsheet(token);
            targetSheetId = sheet.id;
            targetSheetUrl =
              sheet.webViewLink ?? buildDriveFileViewUrl(sheet.id);
            if (createdNew) {
              await saveSpreadsheetSnapshot(token, sheet.id, personalCached.snapshot);
              mergedPersonal = personalCached.snapshot;
            } else {
              const loaded = await loadSpreadsheetSnapshot(token, sheet.id);
              const { merged, needsCloudPush } = reconcileAtrilSnapshots({
                base: personalCached.syncedSnapshot,
                local: personalCached.snapshot,
                cloud: loaded.snapshot,
                hasLocalPendingChanges: Boolean(personalCached.pendingSync || true),
              });
              if (needsCloudPush) {
                await saveSpreadsheetSnapshot(token, sheet.id, merged);
              }
              mergedPersonal = merged;
            }
          } else {
            const loaded = await loadSpreadsheetSnapshot(token, targetSheetId, {
              forceRefresh: syncAllCachedGroups || syncPersonal,
            });
            const { merged, needsCloudPush } = reconcileAtrilSnapshots({
              base: personalCached.syncedSnapshot,
              local: personalCached.snapshot,
              cloud: loaded.snapshot,
              hasLocalPendingChanges: Boolean(personalCached.pendingSync),
            });
            if (needsCloudPush) {
              await saveSpreadsheetSnapshot(token, targetSheetId, merged);
            }
            mergedPersonal = merged;
          }

          const personalSyncIso = new Date().toISOString();
          savePersonalCache({
            ...personalCached,
            spreadsheetId: targetSheetId,
            spreadsheetUrl: targetSheetUrl,
            snapshot: mergedPersonal,
            syncedSnapshot: mergedPersonal,
            updatedAt: personalSyncIso,
            lastSyncedAt: personalSyncIso,
            pendingSync: false,
          });
        } catch (err) {
          if (err instanceof GoogleWorkspaceError && err.status === 401) {
            invalidateAccessToken();
            setAccessToken(null);
            throw err;
          }
          if (err instanceof GoogleWorkspaceError && err.status === 429) {
            throw err;
          }
          // Keep offline cache safely if transient network failure occurs
        }
      }

      // 2) Owned groups: promote any local-pending grp_... groups sequentially (linking existing Drive match if present)
      const currentOwned = loadOwnedGroupsCache().filter((g) => !remainingTrashIds.has(g.id));
      const knownOwnedIds = new Set(currentOwned.map((g) => g.id));
      const extraPendingLocal: DriveSheetSummary[] = [];
      for (const dirtyId of getPendingSyncGroupIds()) {
        if (isLocalPendingGroupId(dirtyId) && !knownOwnedIds.has(dirtyId) && !remainingTrashIds.has(dirtyId)) {
          const dirtyCache = loadGroupCache(dirtyId);
          extraPendingLocal.push({
            id: dirtyId,
            name: `Grupo: ${cleanGroupTitle(dirtyCache?.title || '') || 'GRUPO'}`,
          });
        }
      }
      const pendingLocalGroups = [
        ...currentOwned.filter((g) => isLocalPendingGroupId(g.id)),
        ...extraPendingLocal,
      ];
      const migratedMap = new Map<string, DriveSheetSummary>();

      for (let i = 0; i < pendingLocalGroups.length; i++) {
        const localGroup = pendingLocalGroups[i];
        try {
          if (i > 0) {
            await pauseBetweenSheets(200);
          }
          const cleanName = cleanGroupTitle(localGroup.name) || 'GRUPO';
          const gCache = loadGroupCache(localGroup.id);
          const ownerUid = liveAuthUser?.uid || gCache?.snapshot.groupAccess?.ownerUid;
          const rawGroupSnap: AtrilRepertoireSnapshot = gCache?.snapshot ?? {
            songs: [...SEED_SONGS],
            repertorios: cloneDefaultRepertoires(),
            ritmosOrder: [...DEFAULT_RITMOS_ORDER],
            groupAccess: DEFAULT_GROUP_ACCESS,
          };
          const groupSnap: AtrilRepertoireSnapshot = ownerUid
            ? {
                ...rawGroupSnap,
                groupAccess: {
                  ...(rawGroupSnap.groupAccess ?? DEFAULT_GROUP_ACCESS),
                  ownerUid,
                },
              }
            : rawGroupSnap;
          const { sheet } = await promoteLocalGroupToDriveSingleFlight({
            token,
            localId: localGroup.id,
            groupName: cleanName,
            snapshot: groupSnap,
          });
          migratedMap.set(localGroup.id, sheet);
        } catch (err) {
          if (err instanceof GoogleWorkspaceError && err.status === 401) {
            invalidateAccessToken();
            setAccessToken(null);
            throw err;
          }
          if (err instanceof GoogleWorkspaceError && err.status === 429) {
            throw err;
          }
          // Retain pending local group if Drive call fails
        }
      }

      // 3) List Drive group spreadsheets (strictly trashed = false), verify existence, and clean/merge duplicates
      let listedDriveGroups: DriveSheetSummary[] | null = null;
      try {
        listedDriveGroups = (await listUserGroupSpreadsheets(token)).filter(
          (g) => !remainingTrashIds.has(g.id)
        );
      } catch (listErr) {
        if (listErr instanceof GoogleWorkspaceError && listErr.status === 401) {
          invalidateAccessToken();
          setAccessToken(null);
          throw listErr;
        }
        if (listErr instanceof GoogleWorkspaceError && listErr.status === 429) {
          throw listErr;
        }
      }

      if (listedDriveGroups === null) {
        return { migratedMap };
      }

      const promotedNewIds = new Set(Array.from(migratedMap.values()).map((s) => s.id));
      const listedDriveIdSet = new Set(listedDriveGroups.map((g) => g.id));
      for (const cachedOwned of currentOwned) {
        if (
          isLocalPendingGroupId(cachedOwned.id) ||
          cachedOwned.id.startsWith('demo-group') ||
          promotedNewIds.has(cachedOwned.id)
        ) {
          continue;
        }
        if (!listedDriveIdSet.has(cachedOwned.id)) {
          evictDeletedOwnedGroup(cachedOwned.id);
        }
      }

      const rawDriveGroups: DriveSheetSummary[] = [];
      for (const driveGroup of listedDriveGroups) {
        if (verifyDriveFileStatuses && !getSheetsRateLimitState().isCoolingDown) {
          try {
            const status = await checkOwnerDriveFileStatus(token, driveGroup.id);
            if (status === 'deleted') {
              evictDeletedOwnedGroup(driveGroup.id);
              continue;
            }
          } catch (statusErr) {
            if (statusErr instanceof GoogleWorkspaceError && statusErr.status === 401) {
              invalidateAccessToken();
              setAccessToken(null);
              throw statusErr;
            }
            if (statusErr instanceof GoogleWorkspaceError && statusErr.status === 429) {
              throw statusErr;
            }
          }
        }
        rawDriveGroups.push(driveGroup);
      }

      const preferredIds = new Set<string>();
      if (sessionRef.current?.spreadsheetId) {
        preferredIds.add(sessionRef.current.spreadsheetId);
      }
      for (const g of rawDriveGroups) {
        if (loadGroupCache(g.id)) preferredIds.add(g.id);
      }

      const byNormName = new Map<string, DriveSheetSummary[]>();
      for (const g of rawDriveGroups) {
        const key = cleanGroupTitle(g.name) || g.id;
        const arr = byNormName.get(key) ?? [];
        arr.push(g);
        byNormName.set(key, arr);
      }

      const canonicalDriveGroups: DriveSheetSummary[] = [];
      for (const candidates of byNormName.values()) {
        if (candidates.length === 1) {
          canonicalDriveGroups.push(candidates[0]);
          continue;
        }
        const canonical =
          candidates.find((c) => c.id === sessionRef.current?.spreadsheetId) ??
          candidates.find((c) => Boolean(loadGroupCache(c.id))) ??
          candidates[0];
        canonicalDriveGroups.push(canonical);

        try {
          const canonicalLoaded = await loadSpreadsheetSnapshot(token, canonical.id);
          let canonicalSnap = canonicalLoaded.snapshot;
          let canonicalModified = false;

          for (const dup of candidates) {
            if (dup.id === canonical.id) continue;
            try {
              const dupLoaded = await loadSpreadsheetSnapshot(token, dup.id);
              const { merged } = reconcileAtrilSnapshots({
                base: undefined,
                local: canonicalSnap,
                cloud: dupLoaded.snapshot,
                hasLocalPendingChanges: true,
              });
              if (merged.songs.length > canonicalSnap.songs.length) {
                canonicalSnap = merged;
                canonicalModified = true;
              }
              await trashDriveSpreadsheet(token, dup.id);
              removeGroupCache(dup.id);
            } catch {
              // Skip if a duplicate file could not be read or trashed cleanly
            }
          }

          if (canonicalModified) {
            await saveSpreadsheetSnapshot(token, canonical.id, canonicalSnap);
          }
        } catch (err) {
          if (err instanceof GoogleWorkspaceError && err.status === 429) {
            throw err;
          }
          // Ignore merge failures; dedupeGroupSummaries still guarantees no duplicate UI entries
        }
      }

      const latestTrashSet = new Set([
        ...remainingTrashIds,
        ...deletedGroupIdsRef.current,
        ...loadPendingTrashGroupIds(),
      ]);
      const remainingPendingLocal = currentOwned.filter(
        (g) =>
          isLocalPendingGroupId(g.id) &&
          !migratedMap.has(g.id) &&
          !latestTrashSet.has(g.id)
      );
      const finalGroups = dedupeGroupSummaries(
        [
          ...canonicalDriveGroups.filter((g) => !latestTrashSet.has(g.id)),
          ...remainingPendingLocal,
        ],
        preferredIds
      );
      setExistingGroups(finalGroups);
      saveOwnedGroupsCache(finalGroups);

      const rawJoined = loadJoinedGroups();
      const dedupedJoined = excludeOwnedFromJoinedGroups(
        rawJoined,
        finalGroups,
        promotedGroupIdMapRef.current
      );
      if (dedupedJoined.length !== rawJoined.length) {
        const removedOwnedFromJoined = rawJoined.filter(
          (r) => !dedupedJoined.some((d) => d.spreadsheetId === r.spreadsheetId)
        );
        for (const r of removedOwnedFromJoined) {
          removeJoinedGroup(r.spreadsheetId);
        }
        setJoinedGroups(dedupedJoined);
      }

      // Lazy-loading sync: on Hub/startup (!syncAllCachedGroups), ONLY push groups with dirty offline edits (pendingSync === true).
      // Unmodified groups stay cached locally until opened or synced explicitly, preventing 429 bursts.
      const groupsToSync = canonicalDriveGroups.filter((g) => {
        const gCache = loadGroupCache(g.id);
        if (!gCache) return false;
        return syncAllCachedGroups || Boolean(gCache.pendingSync);
      });

      for (let i = 0; i < groupsToSync.length; i++) {
        const g = groupsToSync[i];
        const gCache = loadGroupCache(g.id);
        if (!gCache) continue;
        try {
          if (i > 0) {
            await pauseBetweenSheets(260);
          }
          const loadedG = await loadSpreadsheetSnapshot(token, g.id, {
            forceRefresh: syncAllCachedGroups,
          });
          const { merged: mergedG, needsCloudPush: pushG } = reconcileAtrilSnapshots({
            base: gCache.syncedSnapshot,
            local: gCache.snapshot,
            cloud: loadedG.snapshot,
            hasLocalPendingChanges: Boolean(gCache.pendingSync),
          });
          if (pushG) {
            await saveSpreadsheetSnapshot(token, g.id, mergedG);
          }
          let isPublic = Boolean(gCache.isPublicReadOnly);
          if (!isPublic && !mergedG.groupAccess?.restrictedToMembers) {
            try {
              const gAttId = (mergedG.groupAccess?.attendanceFolderId || '').trim();
              const gPermOk = gAttId
                ? await grantAnyoneWriterPermission(token, gAttId, { throwOnError: true })
                : false;
              if (gPermOk) {
                await enableGroupLinkSharing(token, g.id);
                isPublic = true;
              }
            } catch {
              // keep existing state if permissions API temporarily fails
            }
          }
          const groupSyncIso = new Date().toISOString();
          const groupTitle = cleanGroupTitle(g.name) || gCache.title;
          saveGroupCache(g.id, {
            ...gCache,
            isPublicReadOnly: isPublic,
            snapshot: mergedG,
            syncedSnapshot: mergedG,
            updatedAt: groupSyncIso,
            lastSyncedAt: groupSyncIso,
            pendingSync: false,
          });
        } catch (err) {
          if (err instanceof GoogleWorkspaceError && err.status === 401) {
            invalidateAccessToken();
            setAccessToken(null);
            throw err;
          }
          if (err instanceof GoogleWorkspaceError && err.status === 429) {
            throw err;
          }
          // ignore transient group sync error
        }
      }

      return { migratedMap };
    },
    [evictDeletedOwnedGroup, promoteLocalGroupToDriveSingleFlight]
  );

  const handleSwitchPendingAccount = useCallback(async () => {
    await logoutGoogle().catch(() => {});
    setGoogleUser(null);
    setAccessToken(null);
    setPendingEmail('');
    setGeneratedCode('');
    setAuthError(null);
    setStage('google-connect');
  }, []);

  const handleGoogleSignIn = async (options?: {
    allowRedirect?: boolean;
  }): Promise<string | null> => {
    setAuthError(null);
    setHubError(null);
    deviceConflictRef.current = false;
    setIsAuthBusy(true);
    try {
      const existingBound =
        boundAccount ?? boundAccountRef.current ?? getBoundGoogleAccount();

      const outcome = await googleSignIn({
        loginHint: existingBound?.email || pendingEmail || undefined,
        allowRedirect: Boolean(options?.allowRedirect),
      });
      if (!outcome || outcome.status === 'redirecting') {
        return null;
      }

      const activeDeviceId =
        (deviceId || deviceIdRef.current || '').trim() ||
        (await getOrCreateDeviceIdentity()).deviceId;
      if (!deviceId) setDeviceId(activeDeviceId);
      deviceIdRef.current = activeDeviceId;

      const signedUser = outcome.user;
      const token = outcome.accessToken;
      if (!signedUser || !token) {
        return null;
      }

      const signedEmail = (signedUser.email || '').trim().toLowerCase();
      if (!signedEmail) {
        await logoutGoogle().catch(() => {});
        setAuthError('No se pudo leer el correo de la cuenta de Google.');
        return null;
      }

      if (
        existingBound &&
        signedEmail !== existingBound.email.toLowerCase()
      ) {
        const lockedMsg = getLockedAccountMessage(existingBound.email);
        deviceConflictRef.current = true;
        await logoutGoogle().catch(() => {});
        setGoogleUser(null);
        setAccessToken(null);
        setAuthError(lockedMsg);
        setHubError(lockedMsg);
        return null;
      }

      const devCode = await deriveDeviceCode(signedEmail, activeDeviceId);
      saveLastRequestCode(devCode);
      setGeneratedCode(devCode);
      setPendingEmail(signedEmail);

      const savedActivation = await loadSavedActivationAsync();
      const savedEmail = (savedActivation?.email || '').trim().toLowerCase();
      const hasValidOfflineLicense = Boolean(
        savedActivation?.activated &&
          savedActivation.deviceId === activeDeviceId &&
          (!savedEmail || savedEmail === signedEmail) &&
          (
            await verifyDeviceCodeForAccountAndDevice({
              enteredCode: savedActivation.requestCode,
              email: signedEmail,
              deviceId: activeDeviceId,
            })
          ).valid
      );

      setGoogleUser(signedUser);
      accessTokenRef.current = token;
      setAccessToken(token);
      setNeedsGoogleReconnect(false);
      setWorkspaceSyncNotice(null);

      if (!hasValidOfflineLicense) {
        isActivatedRef.current = false;
        setIsActivated(false);
        if (pendingSharedGroupRef.current) {
          const pendingParam = pendingSharedGroupRef.current;
          setDriveLinkedFlag(true, signedEmail);
          if (signedUser.displayName?.trim()) {
            saveMemberDisplayName(signedUser.displayName.trim());
          }
          setPendingSharedGroupLink(null);
          void handleJoinGroup(pendingParam, undefined, {
            accessTokenOverride: token,
            authUserOverride: signedUser,
            skipLicenseCheck: true,
          });
          return token;
        }
        setStage('activation');
        return token;
      }

      if (!existingBound) {
        const newBound: BoundGoogleAccount = {
          email: signedEmail,
          displayName: signedUser.displayName || signedEmail,
          boundAt: new Date().toISOString(),
        };
        await saveBoundGoogleAccount(newBound);
        setBoundAccount(newBound);
        boundAccountRef.current = newBound;
      }
      isActivatedRef.current = true;
      setIsActivated(true);

      await migratePendingLocalWorkspacesToDrive(token, signedUser, activeDeviceId);

      if (stageRef.current === 'google-connect') {
        if (pendingSharedGroupRef.current) {
          const pendingParam = pendingSharedGroupRef.current;
          setPendingSharedGroupLink(null);
          void handleJoinGroup(pendingParam, undefined, {
            accessTokenOverride: token,
            authUserOverride: signedUser,
          });
        } else {
          setStage('hub');
        }
      }
      return token;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'No se pudo conectar la cuenta de Google.';
      setAuthError(message);
      return null;
    } finally {
      setIsAuthBusy(false);
    }
  };

  const handleActivated = async ({
    deviceCode,
    usedAt,
  }: {
    deviceCode: string;
    usedAt?: string;
  }) => {
    const resolvedDeviceId =
      deviceId || deviceIdRef.current || (await getOrCreateDeviceIdentity()).deviceId;
    if (!deviceId) setDeviceId(resolvedDeviceId);
    deviceIdRef.current = resolvedDeviceId;

    const activeEmail = (
      pendingEmail ||
      boundAccount?.email ||
      googleUser?.email ||
      ''
    )
      .trim()
      .toLowerCase();

    const normalizedCode = normalizeActivationCode(deviceCode);
    setActivationNotice(null);

    saveActivationRecord({
      deviceId: resolvedDeviceId,
      requestCode: normalizedCode,
      codigo: normalizedCode,
      email: activeEmail || undefined,
      activated: true,
      activatedAt: usedAt || new Date().toISOString(),
    });
    saveLastRequestCode(normalizedCode);
    setGeneratedCode(normalizedCode);

    if (activeEmail && (!boundAccount || boundAccount.email.toLowerCase() !== activeEmail)) {
      const lockedAccount: BoundGoogleAccount = {
        email: activeEmail,
        displayName: googleUser?.displayName || boundAccount?.displayName || activeEmail,
        boundAt: boundAccount?.boundAt || new Date().toISOString(),
      };
      await saveBoundGoogleAccount(lockedAccount);
      setBoundAccount(lockedAccount);
      boundAccountRef.current = lockedAccount;
    }

    isActivatedRef.current = true;
    setIsActivated(true);

    if (pendingSharedGroupRef.current) {
      const pendingParam = pendingSharedGroupRef.current;
      setPendingSharedGroupLink(null);
      const tokenForJoin =
        accessTokenRef.current || (await getAccessToken(activeEmail)) || null;
      void handleJoinGroup(pendingParam, undefined, {
        accessTokenOverride: tokenForJoin,
        authUserOverride: getCurrentAuthUser() ?? googleUser,
      });
      return;
    }
    setStage('hub');
  };

  const handleOpenPersonal = async () => {
    setHubError(null);
    setAuthError(null);
    const workspaceKey = 'personal:main';
    activeWorkspaceKeyRef.current = workspaceKey;

    if (session?.isDemo && !accessToken) {
      const demoSnap = demoSnapshotsRef.current.personal ?? {
        songs: [...SEED_SONGS],
        repertorios: cloneDefaultRepertoires(),
        ritmosOrder: [...DEFAULT_RITMOS_ORDER],
      };
      demoSnapshotsRef.current.personal = demoSnap;
      applySnapshot(demoSnap);
      setSession({
        mode: 'personal',
        isAdmin: true,
        userName: 'MÚSICO',
        workspaceName: 'Mi Repertorio',
        spreadsheetId: null,
        spreadsheetUrl: null,
        shareInviteUrl: null,
        isPublicReadOnly: false,
        isDemo: true,
      });
      setStage('workspace');
      return;
    }

    const enterPersonalWorkspace = (
      snap: AtrilRepertoireSnapshot,
      spreadsheetId: string | null,
      spreadsheetUrl: string | null,
      syncedAt: string | null = null
    ) => {
      if (activeWorkspaceKeyRef.current !== workspaceKey) return;
      applySnapshot(snap, { lastSyncedAt: syncedAt });
      setSession({
        mode: 'personal',
        isAdmin: true,
        userName: activeUserShortName,
        workspaceName: 'Mi Repertorio',
        spreadsheetId,
        spreadsheetUrl,
        shareInviteUrl: null,
        isPublicReadOnly: false,
      });
      setStage('workspace');
    };

    const cached = loadPersonalCache();
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    const reconcilePersonalInBackground = async () => {
      try {
        await syncQueueRef.current.catch(() => {});
        const token = await getFreshDriveAccessToken({
          emailHint: activeUserEmail,
        });

        if (token) {
          const { sheet, createdNew } = await findOrCreatePersonalSpreadsheet(token);
          const sheetUrl =
            sheet.webViewLink ?? buildDriveFileViewUrl(sheet.id);
          const latestCached = loadPersonalCache();

          if (createdNew) {
            const snapToUse = latestCached?.snapshot ?? {
              songs: [...SEED_SONGS],
              repertorios: cloneDefaultRepertoires(),
              ritmosOrder: [...DEFAULT_RITMOS_ORDER],
            };
            await saveSpreadsheetSnapshot(token, sheet.id, snapToUse);
            const nowPersonalIso = new Date().toISOString();
            savePersonalCache({
              title: 'Mi Repertorio',
              spreadsheetId: sheet.id,
              spreadsheetUrl: sheetUrl,
              snapshot: snapToUse,
              syncedSnapshot: snapToUse,
              updatedAt: nowPersonalIso,
              lastSyncedAt: nowPersonalIso,
              pendingSync: false,
            });
            enterPersonalWorkspace(snapToUse, sheet.id, sheetUrl, nowPersonalIso);
            return;
          }

          const loaded = await loadSpreadsheetSnapshot(token, sheet.id);
          const { merged, needsCloudPush } = reconcileAtrilSnapshots({
            base: latestCached?.syncedSnapshot,
            local: latestCached?.snapshot ?? loaded.snapshot,
            cloud: loaded.snapshot,
            hasLocalPendingChanges: Boolean(
              latestCached?.pendingSync &&
                (!latestCached.spreadsheetId || latestCached.spreadsheetId === sheet.id)
            ),
          });
          if (needsCloudPush) {
            await saveSpreadsheetSnapshot(token, sheet.id, merged);
          }
          const nowPersonalIso = new Date().toISOString();
          savePersonalCache({
            title: 'Mi Repertorio',
            spreadsheetId: sheet.id,
            spreadsheetUrl: sheetUrl,
            snapshot: merged,
            syncedSnapshot: merged,
            updatedAt: nowPersonalIso,
            lastSyncedAt: nowPersonalIso,
            pendingSync: false,
          });
          enterPersonalWorkspace(merged, sheet.id, sheetUrl, nowPersonalIso);
          return;
        }
      } catch (err) {
        if (err instanceof GoogleWorkspaceError && err.status === 401) {
          invalidateAccessToken();
          setAccessToken(null);
        }
      }
    };

    // Instant cache-first SPA open (no popup, no page reload)
    if (cached) {
      enterPersonalWorkspace(
        cached.snapshot,
        cached.spreadsheetId ?? null,
        cached.spreadsheetUrl ?? null,
        getCacheLastSyncedAt(cached)
      );
      if (!isOffline) {
        void reconcilePersonalInBackground();
      }
      return;
    }

    if (isOffline) {
      const initialSnap: AtrilRepertoireSnapshot = {
        songs: [...SEED_SONGS],
        repertorios: cloneDefaultRepertoires(),
        ritmosOrder: [...DEFAULT_RITMOS_ORDER],
      };
      savePersonalCache({
        title: 'Mi Repertorio',
        spreadsheetId: null,
        spreadsheetUrl: null,
        snapshot: initialSnap,
        updatedAt: new Date().toISOString(),
        pendingSync: true,
      });
      enterPersonalWorkspace(initialSnap, null, null);
      return;
    }

    setIsLoadingWorkspace(true);
    try {
      if (await getFreshDriveAccessToken({ emailHint: activeUserEmail })) {
        await reconcilePersonalInBackground();
        if (activeWorkspaceKeyRef.current === workspaceKey && loadPersonalCache()) {
          return;
        }
      }

      // Fresh personal workspace initialized locally without any popup or reload
      const initialSnap: AtrilRepertoireSnapshot = {
        songs: [...SEED_SONGS],
        repertorios: cloneDefaultRepertoires(),
        ritmosOrder: [...DEFAULT_RITMOS_ORDER],
      };
      savePersonalCache({
        title: 'Mi Repertorio',
        spreadsheetId: null,
        spreadsheetUrl: null,
        snapshot: initialSnap,
        updatedAt: new Date().toISOString(),
        pendingSync: true,
      });
      enterPersonalWorkspace(initialSnap, null, null);
    } finally {
      setIsLoadingWorkspace(false);
    }
  };
  openPersonalRef.current = handleOpenPersonal;

  const handleCreateGroup = async (groupName: string) => {
    setHubError(null);
    const cleanName = cleanGroupTitle(groupName) || groupName.trim().toUpperCase() || 'MI BANDA';
    const driveLabel = `Grupo: ${cleanName}`;

    // Single-flight guard prevents duplicate creations on rapid clicks
    const inFlightCreate = inFlightCreateGroupNamesRef.current.get(cleanName);
    if (inFlightCreate) {
      await inFlightCreate;
      return;
    }

    const createTask = (async () => {
      if (session?.isDemo && !accessTokenRef.current) {
        const existingDemo = findMatchingGroupByNameOrId(existingGroups, cleanName);
        if (existingDemo) {
          await handleOpenExistingGroup(existingDemo);
          return;
        }
        const demoGroupId = `demo-group-sheet-${Date.now()}`;
        const workspaceKey = `create-group:${demoGroupId}`;
        activeWorkspaceKeyRef.current = workspaceKey;
        const demoGroupSnap: AtrilRepertoireSnapshot = {
          songs: [...SEED_SONGS],
          repertorios: cloneDefaultRepertoires(),
          ritmosOrder: [...DEFAULT_RITMOS_ORDER],
          groupAccess: DEFAULT_GROUP_ACCESS,
        };
        demoSnapshotsRef.current[`group:${demoGroupId}`] = demoGroupSnap;
        applySnapshot(demoGroupSnap);
        setJoinedDevices([]);
        setBlockedDevices([]);
        setExistingGroups((prev) =>
          dedupeGroupSummaries([{ id: demoGroupId, name: driveLabel }, ...prev])
        );
        setSession({
          mode: 'create-group',
          isAdmin: true,
          userName: cleanName,
          workspaceName: cleanName,
          spreadsheetId: demoGroupId,
          spreadsheetUrl: null,
          shareInviteUrl: buildGroupInviteUrl(demoGroupId, cleanName),
          isPublicReadOnly: true,
          isDemo: true,
          clientKey: demoGroupId,
        });
        setStage('workspace');
        return;
      }

      const trashSet = new Set([
        ...deletedGroupIdsRef.current,
        ...loadPendingTrashGroupIds(),
      ]);
      const ownedPool = dedupeGroupSummaries([
        ...loadOwnedGroupsCache(),
        ...existingGroups,
      ]).filter((g) => !trashSet.has(g.id));
      const existingLocal = findMatchingGroupByNameOrId(ownedPool, cleanName);

      if (existingLocal) {
        await handleOpenExistingGroup(existingLocal);
        return;
      }

      // Optimistic instant local creation: zero waiting on Drive API
      const ownerUid = getCurrentAuthUser()?.uid;
      const ownerEmail = (
        activeUserEmail ||
        getCurrentAuthUser()?.email ||
        ''
      )
        .trim()
        .toLowerCase();
      const initialGroupAccess: GroupAccessConfig = {
        ...DEFAULT_GROUP_ACCESS,
        ...(ownerUid ? { ownerUid } : {}),
        ...(ownerEmail ? { ownerEmail } : {}),
      };
      const initialGroupSnap: AtrilRepertoireSnapshot = {
        songs: [...SEED_SONGS],
        repertorios: cloneDefaultRepertoires(),
        ritmosOrder: [...DEFAULT_RITMOS_ORDER],
        groupAccess: initialGroupAccess,
      };
      const localGroupId = `grp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const workspaceKey = `create-group:${localGroupId}`;
      activeWorkspaceKeyRef.current = workspaceKey;
      const nextSummary: DriveSheetSummary = {
        id: localGroupId,
        name: driveLabel,
      };

      applySnapshot(initialGroupSnap);
      setJoinedDevices([]);
      setBlockedDevices([]);

      const nextGroups = dedupeGroupSummaries([
        nextSummary,
        ...loadOwnedGroupsCache().filter(
          (g) => g.id !== localGroupId && !trashSet.has(g.id)
        ),
      ]);
      setExistingGroups(nextGroups);
      saveOwnedGroupsCache(nextGroups);
      saveGroupCache(localGroupId, {
        title: cleanName,
        spreadsheetId: localGroupId,
        spreadsheetUrl: null,
        isPublicReadOnly: false,
        snapshot: initialGroupSnap,
        updatedAt: new Date().toISOString(),
        pendingSync: true,
      });

      setSession({
        mode: 'create-group',
        isAdmin: true,
        userName: activeUserShortName,
        workspaceName: cleanName,
        spreadsheetId: localGroupId,
        spreadsheetUrl: null,
        shareInviteUrl: null,
        isPublicReadOnly: false,
        clientKey: localGroupId,
      });
      cleanSharedGroupUrlInSameTab();
      setStage('workspace');

      // Immediate background Google Drive creation & upload via serialized sync queue
      const isOfflineNow =
        typeof navigator !== 'undefined' && navigator.onLine === false;
      if (!isOfflineNow) {
        pendingSyncCountRef.current += 1;
        setIsSyncing(true);
        const bgCreate = syncQueueRef.current
          .catch(() => {})
          .then(async () => {
            const silentToken = await getFreshDriveAccessToken({
              emailHint: activeUserEmail,
            });
            if (!silentToken) {
              setNeedsGoogleReconnect(true);
              setWorkspaceSyncNotice({
                message:
                  'El grupo se guardó localmente. Toca "Reconectar Drive" para subirlo a Google Drive.',
                needsReconnect: true,
              });
              return;
            }
            if (!accessTokenRef.current) {
              setAccessToken(silentToken);
            }
            if (
              deletedGroupIdsRef.current.has(localGroupId) ||
              loadPendingTrashGroupIds().includes(localGroupId)
            ) {
              return;
            }
            const latestSnap =
              loadGroupCache(localGroupId)?.snapshot ?? initialGroupSnap;
            await promoteLocalGroupToDriveSingleFlight({
              token: silentToken,
              localId: localGroupId,
              groupName: cleanName,
              snapshot: latestSnap,
              skipExistingSearch: true,
            });
          })
          .catch((err) => {
            if (err instanceof GoogleWorkspaceError && err.status === 401) {
              invalidateAccessToken();
              setAccessToken(null);
              setNeedsGoogleReconnect(true);
              setWorkspaceSyncNotice({
                message:
                  'El grupo está guardado localmente. Toca "Reconectar Drive" para subirlo a Google Drive.',
                needsReconnect: true,
              });
              return;
            }
            void runAutoBackgroundSyncRef.current(false);
          })
          .finally(() => {
            pendingSyncCountRef.current = Math.max(0, pendingSyncCountRef.current - 1);
            if (pendingSyncCountRef.current === 0) {
              setIsSyncing(false);
            }
          });
        syncQueueRef.current = bgCreate;
      }
    })();

    inFlightCreateGroupNamesRef.current.set(cleanName, createTask);
    try {
      await createTask;
    } finally {
      inFlightCreateGroupNamesRef.current.delete(cleanName);
    }
  };

  const handleOpenExistingGroup = async (sheet: DriveSheetSummary) => {
    const cleanName = cleanGroupTitle(sheet.name) || 'GRUPO';
    const workspaceKey = `create-group:${sheet.id}`;
    activeWorkspaceKeyRef.current = workspaceKey;

    if (session?.isDemo && !accessToken && sheet.id.startsWith('demo-group')) {
      const demoSnap = demoSnapshotsRef.current[`group:${sheet.id}`] ?? {
        songs: [...SEED_SONGS],
        repertorios: cloneDefaultRepertoires(),
        ritmosOrder: [...DEFAULT_RITMOS_ORDER],
        groupAccess: DEFAULT_GROUP_ACCESS,
      };
      demoSnapshotsRef.current[`group:${sheet.id}`] = demoSnap;
      applySnapshot(demoSnap);
      setJoinedDevices(demoSnap.groupAccess?.joinedDevices || []);
      setBlockedDevices(demoSnap.groupAccess?.blockedDevices || []);
      setSession({
        mode: 'create-group',
        isAdmin: true,
        userName: cleanName,
        workspaceName: cleanName,
        spreadsheetId: sheet.id,
        spreadsheetUrl: null,
        shareInviteUrl: buildGroupInviteUrl(sheet.id, cleanName),
        isPublicReadOnly: true,
        isDemo: true,
        clientKey: sheet.id,
      });
      cleanSharedGroupUrlInSameTab();
      setStage('workspace');
      return;
    }

    setHubError(null);
    const isPendingDrive = isLocalPendingGroupId(sheet.id);
    const defaultSheetUrl = isPendingDrive
      ? null
      : sheet.webViewLink ?? buildDriveFileViewUrl(sheet.id);

    const enterGroupWorkspace = (
      snap: AtrilRepertoireSnapshot,
      sheetUrl: string | null,
      isPublic: boolean,
      joinedList: GroupDeviceEntry[] = snap.groupAccess?.joinedDevices || [],
      blockedList: GroupDeviceEntry[] = snap.groupAccess?.blockedDevices || [],
      syncedAt: string | null = null
    ) => {
      if (activeWorkspaceKeyRef.current !== workspaceKey) return;
      applySnapshot(snap, { lastSyncedAt: syncedAt });
      setJoinedDevices(joinedList);
      setBlockedDevices(blockedList);
      setSession({
        mode: 'create-group',
        isAdmin: true,
        userName: activeUserShortName,
        workspaceName: cleanName,
        spreadsheetId: sheet.id,
        spreadsheetUrl: sheetUrl,
        shareInviteUrl: isPendingDrive ? null : buildGroupInviteUrl(sheet.id, cleanName),
        isPublicReadOnly: isPublic,
        clientKey: sheet.id,
      });
      cleanSharedGroupUrlInSameTab();
      setStage('workspace');
    };

    const cached = loadGroupCache(sheet.id);
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    const refreshGroupInBackground = async () => {
      try {
        await syncQueueRef.current.catch(() => {});
        const token = await getFreshDriveAccessToken({
          emailHint: activeUserEmail,
        });

        if (token && !isPendingDrive) {
          const authUid = getCurrentAuthUser()?.uid;
          const loaded = await loadSpreadsheetSnapshot(token, sheet.id, {
            forceRefresh: true,
          });
          const latestCached = loadGroupCache(sheet.id);
          const { merged, needsCloudPush } = reconcileAtrilSnapshots({
            base: latestCached?.syncedSnapshot,
            local: latestCached?.snapshot ?? loaded.snapshot,
            cloud: loaded.snapshot,
            hasLocalPendingChanges: Boolean(latestCached?.pendingSync),
          });
          const mergedBlocked = merged.groupAccess?.blockedDevices || [];
          const mergedBlockedEmails = merged.groupAccess?.blockedEmails || [];
          const nextJoined = mergeJoinedDeviceLists(
            [
              merged.groupAccess?.joinedDevices,
              latestCached?.snapshot.groupAccess?.joinedDevices,
            ],
            mergedBlocked,
            mergedBlockedEmails
          );
          const resolvedOwnerUid = merged.groupAccess?.ownerUid || authUid;
          const mergedWithAccess: AtrilRepertoireSnapshot = {
            ...merged,
            groupAccess: {
              ...(merged.groupAccess ?? DEFAULT_GROUP_ACCESS),
              ...(resolvedOwnerUid ? { ownerUid: resolvedOwnerUid } : {}),
              joinedDevices: nextJoined,
              blockedDevices: mergedBlocked,
              blockedEmails: mergedBlockedEmails,
            },
          };

          const cloudJoinedCount = loaded.snapshot.groupAccess?.joinedDevices?.length ?? 0;
          const needsOwnerOrMemberPush =
            needsCloudPush ||
            nextJoined.length !== cloudJoinedCount ||
            Boolean(resolvedOwnerUid && !loaded.snapshot.groupAccess?.ownerUid);

          if (needsOwnerOrMemberPush) {
            await saveSpreadsheetSnapshot(token, sheet.id, mergedWithAccess);
          }
          const perms = await listSpreadsheetPermissions(token, sheet.id).catch(() => ({
            isPublicAnyone: Boolean(latestCached?.isPublicReadOnly),
            users: [],
          }));

          const nowIso = new Date().toISOString();
          saveGroupCache(sheet.id, {
            title: cleanName,
            spreadsheetId: sheet.id,
            spreadsheetUrl: defaultSheetUrl,
            isPublicReadOnly: perms.isPublicAnyone,
            snapshot: mergedWithAccess,
            syncedSnapshot: mergedWithAccess,
            updatedAt: nowIso,
            lastSyncedAt: nowIso,
            pendingSync: false,
          });

          enterGroupWorkspace(
            mergedWithAccess,
            defaultSheetUrl,
            perms.isPublicAnyone,
            nextJoined,
            mergedBlocked,
            nowIso
          );
          return;
        }

        if (!token && !isPendingDrive && !isOffline) {
          const publicStatus = await checkPublicDriveFileStatus(sheet.id, true);
          if (publicStatus.kind === 'deleted') {
            evictDeletedOwnedGroup(
              sheet.id,
              'Este grupo ya no existe o fue enviado a la papelera de Google Drive.'
            );
          }
        }
      } catch (err) {
        if (err instanceof GoogleWorkspaceError && err.status === 401) {
          invalidateAccessToken();
          setAccessToken(null);
        } else if (
          isGroupDeletedError(err) ||
          (err instanceof GoogleWorkspaceError && (err.status === 404 || err.status === 410))
        ) {
          evictDeletedOwnedGroup(
            sheet.id,
            'Este grupo ya no existe o fue enviado a la papelera de Google Drive.'
          );
        }
      }
    };

    // Instant cache-first SPA open: NEVER triggers popups, redirects, or page reload
    if (cached) {
      enterGroupWorkspace(
        cached.snapshot,
        isPendingDrive ? null : cached.spreadsheetUrl ?? defaultSheetUrl,
        Boolean(cached.isPublicReadOnly),
        cached.snapshot.groupAccess?.joinedDevices || [],
        cached.snapshot.groupAccess?.blockedDevices || [],
        getCacheLastSyncedAt(cached)
      );
      if (!isOffline) {
        void refreshGroupInBackground();
      }
      return;
    }

    if (isOffline) {
      setHubError('Estás sin conexión y este grupo aún no tiene copia offline.');
      return;
    }

    setIsLoadingWorkspace(true);
    try {
      await refreshGroupInBackground();
      if (deletedGroupIdsRef.current.has(sheet.id)) {
        return;
      }
      if (activeWorkspaceKeyRef.current === workspaceKey && loadGroupCache(sheet.id)) {
        return;
      }

      if (!isPendingDrive) {
        try {
          const loaded = await loadPublicGroupSpreadsheet(sheet.id, null, {
            forceRefresh: true,
            clearErrorHalt: true,
          });
          const nowIso = new Date().toISOString();
          saveGroupCache(sheet.id, {
            title: cleanName,
            spreadsheetId: sheet.id,
            spreadsheetUrl: defaultSheetUrl,
            isPublicReadOnly: true,
            snapshot: loaded.snapshot,
            syncedSnapshot: loaded.snapshot,
            updatedAt: nowIso,
            lastSyncedAt: nowIso,
            pendingSync: false,
          });
          enterGroupWorkspace(
            loaded.snapshot,
            defaultSheetUrl,
            true,
            loaded.snapshot.groupAccess?.joinedDevices || [],
            loaded.snapshot.groupAccess?.blockedDevices || [],
            nowIso
          );
          return;
        } catch (pubErr) {
          if (
            isGroupDeletedError(pubErr) ||
            (pubErr instanceof GoogleWorkspaceError &&
              (pubErr.status === 404 || pubErr.status === 410))
          ) {
            evictDeletedOwnedGroup(
              sheet.id,
              'Este grupo ya no existe o fue enviado a la papelera de Google Drive.'
            );
            return;
          }
          // Group is private in Drive and needs Sync once to fetch without local cache
        }
      }

      setHubError(
        'Este grupo aún no está guardado en este dispositivo. Pulsa el botón de sincronización (arriba a la derecha) para descargarlo.'
      );
    } finally {
      setIsLoadingWorkspace(false);
    }
  };
  openExistingGroupRef.current = handleOpenExistingGroup;

  const handleJoinGroup = async (
    linkOrId: string,
    memberName?: string,
    joinOptions?: {
      accessTokenOverride?: string | null;
      authUserOverride?: User | null;
      skipLicenseCheck?: boolean;
    }
  ) => {
    setHubError(null);
    setWorkspaceSyncNotice(null);
    const sharePayload = extractShareGroupPayload(linkOrId);
    const sheetId = sharePayload?.spreadsheetId ?? null;
    if (!sheetId) {
      setHubError(
        'Enlace inválido. Pega el enlace compartido de ATRIL o de Google Sheets.'
      );
      return;
    }

    const trashSet = new Set([
      ...deletedGroupIdsRef.current,
      ...loadPendingTrashGroupIds(),
    ]);
    if (trashSet.has(sheetId)) {
      evictDeletedGroupForMember(sheetId);
      return;
    }

    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    // Only enforce/revalidate director/personal license if the user has a local activation (never block autonomous guest joins on license sheet)
    if (!sessionRef.current?.isDemo && !joinOptions?.skipLicenseCheck && isActivatedRef.current) {
      const savedAct = loadSavedActivation();
      const activeDevId = (deviceIdRef.current || deviceId || savedAct?.deviceId || '').trim();
      const licenseEmail = (
        boundAccountRef.current?.email ||
        savedAct?.email ||
        joinOptions?.authUserOverride?.email ||
        googleUser?.email ||
        pendingEmail ||
        ''
      )
        .trim()
        .toLowerCase();

      const hasRecord = Boolean(
        savedAct?.activated && activeDevId && savedAct.deviceId === activeDevId
      );
      const offlineCodeValid =
        hasRecord && licenseEmail && savedAct?.requestCode
          ? (
              await verifyDeviceCodeForAccountAndDevice({
                enteredCode: savedAct.requestCode,
                email: licenseEmail,
                deviceId: activeDevId,
              })
            ).valid
          : false;

      if (!offlineCodeValid) {
        setPendingSharedGroupLink(linkOrId);
        isActivatedRef.current = false;
        setIsActivated(false);
        const msg = 'Activa tu licencia en este dispositivo antes de unirte a un grupo compartido.';
        if (licenseEmail) {
          setPendingEmail(licenseEmail);
          setActivationNotice(msg);
          setStage('activation');
        } else {
          setAuthError(msg);
          setStage('google-connect');
        }
        return;
      }

      if (!isOffline) {
        const storedCode = normalizeActivationCode(
          savedAct?.codigo || savedAct?.requestCode || ''
        );
        if (storedCode) {
          const licCheck = await verifyLicenseViaAppsScript({
            code: storedCode,
            minIntervalMs: 30_000,
          });
          if (licCheck.outcome === 'revoked') {
            clearActivationRecord();
            setPendingSharedGroupLink(linkOrId);
            isActivatedRef.current = false;
            setIsActivated(false);
            const revokedReason =
              licCheck.reason ||
              'Tu código de activación fue eliminado o revocado por el administrador.';
            setGeneratedCode((prev) => prev || storedCode);
            if (licenseEmail) {
              setPendingEmail(licenseEmail);
              setActivationNotice(revokedReason);
              setStage('activation');
            } else {
              setActivationNotice(revokedReason);
              setAuthError(revokedReason);
              setStage('google-connect');
            }
            return;
          }
        }
      }
    }

    // Synchronous local owner match first (never block on network)
    const ownedPool = dedupeGroupSummaries([
      ...loadOwnedGroupsCache(),
      ...existingGroups,
    ]).filter((g) => !trashSet.has(g.id));
    const ownedMatch = findOwnedGroupForSharedLink(
      ownedPool,
      linkOrId,
      promotedGroupIdMapRef.current
    );

    if (ownedMatch) {
      removeJoinedGroup(sheetId);
      setJoinedGroups(
        excludeOwnedFromJoinedGroups(
          removeJoinedGroup(ownedMatch.id),
          ownedPool,
          promotedGroupIdMapRef.current
        )
      );
      await handleOpenExistingGroup(ownedMatch);
      return;
    }

    if (memberName?.trim()) {
      saveMemberDisplayName(memberName);
    }
    const activeAuthUser = joinOptions?.authUserOverride ?? getCurrentAuthUser();
    const rawBoundDisplay =
      boundAccountRef.current?.displayName && !boundAccountRef.current.displayName.includes('@')
        ? boundAccountRef.current.displayName
        : boundAccount?.displayName && !boundAccount.displayName.includes('@')
          ? boundAccount.displayName
          : '';
    const realGoogleName = (
      activeAuthUser?.displayName ||
      googleUser?.displayName ||
      rawBoundDisplay ||
      memberName?.trim() ||
      loadMemberDisplayName() ||
      ''
    ).trim();
    const effectiveName = realGoogleName
      ? resolveGuestDisplayLabel(realGoogleName).name
      : getFriendlyDeviceLabel('');
    const effectiveGuestEmail =
      (
        activeAuthUser?.email ||
        activeUserEmail ||
        boundAccountRef.current?.email ||
        ''
      )
        .trim()
        .toLowerCase() || null;

    const workspaceKey = `join-group:${sheetId}`;
    activeWorkspaceKeyRef.current = workspaceKey;

    if (session?.isDemo && sheetId.startsWith('demo-group-sheet')) {
      const demoSnap = demoSnapshotsRef.current[`group:${sheetId}`] ?? {
        songs: [...SEED_SONGS],
        repertorios: cloneDefaultRepertoires(),
        ritmosOrder: [...DEFAULT_RITMOS_ORDER],
        groupAccess,
      };
      const accessCheck = checkGroupMemberAccess(
        demoSnap.groupAccess ?? groupAccess,
        activeUserEmail,
        deviceId
      );
      const serverJoin = await registerDeviceJoinToGroup(
        sheetId,
        deviceId || 'DEV-DEMO',
        effectiveName,
        activeUserEmail ?? undefined,
        {
          isDemo: true,
          snapshot: demoSnap,
        }
      );
      if (!accessCheck.allowed || !serverJoin.allowed) {
        setHubError(
          serverJoin.reason ?? accessCheck.reason ?? 'Acceso denegado a este grupo.'
        );
        return;
      }
      const updatedDemoSnap: AtrilRepertoireSnapshot = serverJoin.entry
        ? {
            ...demoSnap,
            groupAccess: upsertJoinedDeviceEntry(demoSnap.groupAccess, serverJoin.entry),
          }
        : demoSnap;
      demoSnapshotsRef.current[`group:${sheetId}`] = updatedDemoSnap;
      const matchedSummary = existingGroups.find((g) => g.id === sheetId);
      const demoName = matchedSummary
        ? cleanGroupTitle(matchedSummary.name)
        : 'Grupo Compartido (Solo lectura)';
      const cleanInviteUrl = buildGroupInviteUrl(sheetId, demoName);
      const updatedJoined = saveJoinedGroup({
        spreadsheetId: sheetId,
        name: demoName,
        inviteLink: cleanInviteUrl,
        lastOpenedAt: new Date().toISOString(),
      });
      setJoinedGroups(updatedJoined);
      applySnapshot(updatedDemoSnap);
      setJoinedDevices(updatedDemoSnap.groupAccess?.joinedDevices || []);
      setBlockedDevices(updatedDemoSnap.groupAccess?.blockedDevices || []);
      setSession({
        mode: 'join-group',
        isAdmin: false,
        userName: effectiveName.toUpperCase(),
        workspaceName: demoName,
        spreadsheetId: sheetId,
        spreadsheetUrl: null,
        shareInviteUrl: cleanInviteUrl,
        isPublicReadOnly: true,
        isDemo: true,
      });
      cleanSharedGroupUrlInSameTab();
      setStage('workspace');
      return;
    }

    const cached = loadGroupCache(sheetId);

    const openAsCreatorIfOwner = async (
      snap: AtrilRepertoireSnapshot,
      rawTitle?: string,
      candidateOwnedPool: DriveSheetSummary[] = ownedPool
    ): Promise<boolean> => {
      if (
        deletedGroupIdsRef.current.has(sheetId) ||
        !isUserOwnerOfGroup({
          spreadsheetId: sheetId,
          ownedGroups: candidateOwnedPool,
          promotedIdMap: promotedGroupIdMapRef.current,
          groupAccess: snap.groupAccess,
          userEmail: activeUserEmail,
          userUid: getCurrentAuthUser()?.uid,
        })
      ) {
        return false;
      }
      const cleanOwnedName =
        cleanGroupTitle(rawTitle || '') ||
        cleanGroupTitle(sharePayload?.groupName || '') ||
        'GRUPO';
      const ownedSheetUrl = buildDriveFileViewUrl(sheetId);
      const ownedSummary: DriveSheetSummary = {
        id: sheetId,
        name: `Grupo: ${cleanOwnedName}`,
        webViewLink: ownedSheetUrl,
      };
      const nextOwned = dedupeGroupSummaries([ownedSummary, ...candidateOwnedPool]);
      saveOwnedGroupsCache(nextOwned);
      setExistingGroups(nextOwned);
      setJoinedGroups(
        excludeOwnedFromJoinedGroups(
          removeJoinedGroup(sheetId),
          nextOwned,
          promotedGroupIdMapRef.current
        )
      );
      const nowOwnedIso = new Date().toISOString();
      saveGroupCache(sheetId, {
        title: cleanOwnedName,
        spreadsheetId: sheetId,
        spreadsheetUrl: ownedSheetUrl,
        isPublicReadOnly: true,
        snapshot: snap,
        syncedSnapshot: snap,
        updatedAt: nowOwnedIso,
        lastSyncedAt: nowOwnedIso,
        pendingSync: false,
      });
      if (
        activeWorkspaceKeyRef.current === workspaceKey ||
        activeWorkspaceKeyRef.current === `create-group:${sheetId}`
      ) {
        await handleOpenExistingGroup(ownedSummary);
      }
      return true;
    };

    const verifyAndApplyJoin = (hadLocalCache: boolean) => {
      if (isOffline || isTabSupersededRef.current) return;
      haltedJoinedSyncSheetIdRef.current = null;
      setHaltedJoinedSyncSheetId(null);
      setIsSyncing(true);
      void (async () => {
        try {
          const latestOwnedPool = ownedPool;

          if (isTabSupersededRef.current) return;

          const loaded = await loadPublicGroupWithAutoRetry(sheetId, {
            forceRefresh: true,
            preferPublicFirst: true,
            isCancelled: () => isTabSupersededRef.current,
          });
          if (isTabSupersededRef.current) return;

          if (await openAsCreatorIfOwner(loaded.snapshot, loaded.title, latestOwnedPool)) {
            return;
          }

          const priorityFolderId =
            sharePayload?.attendanceFolderId ||
            loaded.snapshot.groupAccess?.attendanceFolderId ||
            null;
          const joinRequestStatus = checkGroupJoinRequestStatus(
            loaded.snapshot.groupAccess,
            activeUserEmail,
            deviceId
          );
          const resolvedStatus: 'pending' | 'approved' =
            joinRequestStatus.status === 'approved' ? 'approved' : 'pending';
          const serverJoin =
            joinRequestStatus.status !== 'blocked'
              ? await registerDeviceJoinToGroup(
                  sheetId,
                  deviceId,
                  effectiveName,
                  activeUserEmail ?? undefined,
                  {
                    groupOwnerUid: loaded.snapshot.groupAccess?.ownerUid,
                    snapshot: loaded.snapshot,
                    accessToken: accessTokenRef.current,
                    attendanceFolderId: priorityFolderId,
                    forceRemoteWrite: true,
                    status: resolvedStatus,
                  }
                )
              : { allowed: false, reason: joinRequestStatus.reason };
          if (isTabSupersededRef.current) return;

          if (joinRequestStatus.status === 'blocked' || !serverJoin.allowed) {
            const latestCached = loadGroupCache(sheetId);
            if (latestCached) {
              saveGroupCache(sheetId, { ...latestCached, lastAccessBlocked: true });
            }
            clearLocalDriveAttendanceStateForFolder(
              loaded.snapshot.groupAccess?.attendanceFolderId
            );
            setJoinedGroups(removeJoinedGroup(sheetId));
            const blockedMsg =
              serverJoin.reason ??
              joinRequestStatus.reason ??
              'No tienes acceso a este grupo porque este dispositivo o cuenta fue bloqueado por el administrador.';
            const fallback = getFallbackStageForAuthState();
            if (
              activeWorkspaceKeyRef.current === workspaceKey ||
              activeWorkspaceKeyRef.current === `join-group:${sheetId}`
            ) {
              activeWorkspaceKeyRef.current = '';
              setShareModalOpen(false);
              setTrashSummaryModalOpen(false);
              setSession(null);
              setWorkspaceSyncNotice(null);
              setStage(fallback);
            }
            if (fallback === 'hub') {
              setHubError(blockedMsg);
            } else if (fallback === 'activation') {
              setActivationNotice(blockedMsg);
            } else {
              setAuthError(blockedMsg);
            }
            return;
          }
          const cleanTitle =
            cleanGroupTitle(loaded.title) ||
            cleanGroupTitle(sharePayload?.groupName || '') ||
            'GRUPO COMPARTIDO';
          const cleanInviteUrl = buildGroupInviteUrl(
            sheetId,
            cleanTitle,
            sharePayload?.attendanceFolderId || loaded.snapshot.groupAccess?.attendanceFolderId
          );
          const snapshotWithJoin: AtrilRepertoireSnapshot = serverJoin.entry
            ? {
                ...loaded.snapshot,
                groupAccess: upsertJoinedDeviceEntry(
                  loaded.snapshot.groupAccess,
                  serverJoin.entry
                ),
              }
            : loaded.snapshot;
          const joinSyncIso = new Date().toISOString();
          saveGroupCache(sheetId, {
            title: cleanTitle,
            spreadsheetId: sheetId,
            spreadsheetUrl: buildDriveFileViewUrl(sheetId),
            isPublicReadOnly: true,
            snapshot: snapshotWithJoin,
            updatedAt: joinSyncIso,
            lastSyncedAt: joinSyncIso,
            lastAccessBlocked: false,
          });
          const updatedJoined = saveJoinedGroup({
            spreadsheetId: sheetId,
            name: cleanTitle,
            inviteLink: cleanInviteUrl,
            lastOpenedAt: joinSyncIso,
          });
          setJoinedGroups(updatedJoined);
          if (resolvedStatus === 'pending') {
            if (activeWorkspaceKeyRef.current === workspaceKey) {
              activeWorkspaceKeyRef.current = '';
              setSession(null);
              pendingApprovalAutoRetryCountRef.current = 0;
              setPendingApprovalGroup({
                spreadsheetId: sheetId,
                groupName: cleanTitle,
                inviteLink: cleanInviteUrl,
                attendanceFolderId:
                  sharePayload?.attendanceFolderId ||
                  loaded.snapshot.groupAccess?.attendanceFolderId ||
                  null,
              });
              setIsAutoSyncingPendingApproval(Boolean(serverJoin.attendanceError));
              setPendingApprovalError(serverJoin.attendanceError ?? null);
              cleanSharedGroupUrlInSameTab();
              setStage('pending-approval');
            }
            return;
          }
          if (activeWorkspaceKeyRef.current === workspaceKey) {
            applySnapshot(snapshotWithJoin, { lastSyncedAt: joinSyncIso });
            setJoinedDevices(snapshotWithJoin.groupAccess?.joinedDevices || []);
            setBlockedDevices(snapshotWithJoin.groupAccess?.blockedDevices || []);
            setSession({
              mode: 'join-group',
              isAdmin: false,
              userName: effectiveName.toUpperCase(),
              workspaceName: cleanTitle,
              spreadsheetId: sheetId,
              spreadsheetUrl: buildDriveFileViewUrl(sheetId),
              shareInviteUrl: cleanInviteUrl,
              isPublicReadOnly: true,
            });
            setWorkspaceSyncNotice(
              serverJoin.attendanceError ? { message: serverJoin.attendanceError } : null
            );
            setPendingApprovalGroup(null);
            setPendingApprovalError(null);
            cleanSharedGroupUrlInSameTab();
            setStage('workspace');
          }
        } catch (err) {
          if (isTabSupersededRef.current) return;
          const exactReason = err instanceof Error && err.message ? err.message : '';
          const driveUrl = buildDriveFileViewUrl(sheetId);
          console.error('[ATRIL] Error al unirse al grupo compartido:', exactReason || err, {
            fileId: sheetId,
            driveUrl,
            reason: exactReason,
            error: err,
          });
          const errStatus = err instanceof GoogleWorkspaceError ? err.status : 0;
          if (isGroupDeletedError(err)) {
            haltedJoinedSyncSheetIdRef.current = sheetId;
            setHaltedJoinedSyncSheetId(sheetId);
            evictDeletedGroupForMember(sheetId, 'El director eliminó este grupo');
            return;
          }
          const clearNoticeMessage =
            errStatus === 403
              ? 'Permiso pendiente en Google Drive: aún se está confirmando el acceso público a este grupo.'
              : exactReason && exactReason.includes('drive.google.com')
                ? exactReason
                : exactReason || 'No se pudo abrir el repertorio del grupo.';

          if (activeWorkspaceKeyRef.current === workspaceKey) {
            if (!hadLocalCache) {
              const fallback = getFallbackStageForAuthState();
              activeWorkspaceKeyRef.current = '';
              setShareModalOpen(false);
              setTrashSummaryModalOpen(false);
              setSession(null);
              setWorkspaceSyncNotice(null);
              cleanSharedGroupUrlInSameTab();
              setStage(fallback);
              if (fallback === 'hub') {
                setHubError(clearNoticeMessage);
              } else if (fallback === 'activation') {
                setActivationNotice(clearNoticeMessage);
              } else {
                setAuthError(clearNoticeMessage);
              }
              return;
            }
            if (errStatus === 403 || errStatus === 502 || errStatus === 503) {
              setWorkspaceSyncNotice({
                message: clearNoticeMessage,
              });
            }
          }
        } finally {
          if (!isTabSupersededRef.current) {
            setIsSyncing(false);
          }
        }
      })();
    };

    if (cached?.lastAccessBlocked && isOffline) {
      setHubError(
        'Este dispositivo fue vetado por el director del grupo y no tiene acceso al repertorio.'
      );
      return;
    }

    if (cached && isOffline) {
      if (
        cached.snapshot.groupAccess?.deleted ||
        cached.snapshot.groupAccess?.status === 'DELETED'
      ) {
        evictDeletedGroupForMember(sheetId, 'El director eliminó este grupo');
        return;
      }
      if (await openAsCreatorIfOwner(cached.snapshot, cached.title)) {
        return;
      }
      const offlineCheck = checkGroupJoinRequestStatus(
        cached.snapshot.groupAccess,
        activeUserEmail,
        deviceId
      );
      if (offlineCheck.status === 'blocked') {
        setHubError(offlineCheck.reason ?? 'Acceso restringido a este grupo.');
        return;
      }
      const cleanOfflineTitle = cleanGroupTitle(cached.title) || 'GRUPO COMPARTIDO';
      const cleanOfflineInvite = buildGroupInviteUrl(sheetId, cleanOfflineTitle);
      if (offlineCheck.status === 'pending') {
        setPendingApprovalGroup({
          spreadsheetId: sheetId,
          groupName: cleanOfflineTitle,
          inviteLink: cleanOfflineInvite,
        });
        setPendingApprovalError(null);
        cleanSharedGroupUrlInSameTab();
        setStage('pending-approval');
        return;
      }
      const localJoin = await registerDeviceJoinToGroup(
        sheetId,
        deviceId,
        effectiveName,
        activeUserEmail ?? undefined,
        {
          groupOwnerUid: cached.snapshot.groupAccess?.ownerUid,
          snapshot: cached.snapshot,
          skipRemote: true,
          status: 'approved',
        }
      );
      const cachedWithJoin: AtrilRepertoireSnapshot = localJoin.entry
        ? {
            ...cached.snapshot,
            groupAccess: upsertJoinedDeviceEntry(cached.snapshot.groupAccess, localJoin.entry),
          }
        : cached.snapshot;
      applySnapshot(cachedWithJoin, { lastSyncedAt: getCacheLastSyncedAt(cached) });
      setJoinedDevices(cachedWithJoin.groupAccess?.joinedDevices || []);
      setBlockedDevices(cachedWithJoin.groupAccess?.blockedDevices || []);
      setSession({
        mode: 'join-group',
        isAdmin: false,
        userName: effectiveName.toUpperCase(),
        workspaceName: cleanOfflineTitle,
        spreadsheetId: sheetId,
        spreadsheetUrl: buildDriveFileViewUrl(sheetId),
        shareInviteUrl: cleanOfflineInvite,
        isPublicReadOnly: true,
      });
      setWorkspaceSyncNotice({
        message: 'Sin conexión a internet. Se muestran los datos guardados en este dispositivo.',
      });
      setPendingApprovalGroup(null);
      setPendingApprovalError(null);
      cleanSharedGroupUrlInSameTab();
      setStage('workspace');
      return;
    }

    if (!isOffline) {
      const alreadyJoined = isGroupJoinedOnDevice(sheetId);
      let liveGuestToken =
        joinOptions?.accessTokenOverride ||
        (await getFreshDriveAccessToken({
          emailHint: effectiveGuestEmail,
          userInitiated: false,
          verifyLive: false,
        }));

      if (!liveGuestToken && !alreadyJoined) {
        setPendingSharedGroupLink(linkOrId);
        stageRef.current = 'google-connect';
        setStage('google-connect');
        return;
      }

      // Online: ALWAYS check Drive file status (fields=id,trashed) and blockedDevices BEFORE entering or writing attendance
      if (cached && (cached.snapshot.groupAccess?.deleted || cached.snapshot.groupAccess?.status === 'DELETED')) {
        evictDeletedGroupForMember(sheetId, 'El director eliminó este grupo');
        return;
      }
      setIsLoadingWorkspace(true);
      try {
        haltedJoinedSyncSheetIdRef.current = null;
        setHaltedJoinedSyncSheetId(null);
        setJoinSyncStatusText('Sincronizando grupo...');
        const loaded = await loadPublicGroupWithAutoRetry(sheetId, {
          forceRefresh: true,
          preferPublicFirst: true,
          clearErrorHalt: true,
          isCancelled: () => isTabSupersededRef.current,
          onRetry: () => setJoinSyncStatusText('Sincronizando grupo...'),
        });
        setJoinSyncStatusText(null);
        if (isTabSupersededRef.current) return;

        if (await openAsCreatorIfOwner(loaded.snapshot, loaded.title, ownedPool)) {
          return;
        }

        const priorityFolderId =
          sharePayload?.attendanceFolderId ||
          loaded.snapshot.groupAccess?.attendanceFolderId ||
          null;
        const joinRequestStatus = checkGroupJoinRequestStatus(
          loaded.snapshot.groupAccess,
          effectiveGuestEmail,
          deviceId
        );
        const resolvedStatus: 'pending' | 'approved' =
          joinRequestStatus.status === 'approved' ? 'approved' : 'pending';
        const localJoin =
          joinRequestStatus.status !== 'blocked'
            ? await registerDeviceJoinToGroup(
                sheetId,
                deviceId,
                realGoogleName || effectiveName,
                effectiveGuestEmail ?? undefined,
                {
                  groupOwnerUid: loaded.snapshot.groupAccess?.ownerUid,
                  snapshot: loaded.snapshot,
                  accessToken: liveGuestToken,
                  attendanceFolderId: priorityFolderId,
                  authUser: activeAuthUser,
                  forceRemoteWrite: Boolean(liveGuestToken),
                  status: resolvedStatus,
                }
              )
            : { allowed: false, reason: joinRequestStatus.reason };

        if (joinRequestStatus.status === 'blocked' || !localJoin.allowed) {
          if (cached) {
            saveGroupCache(sheetId, {
              ...cached,
              snapshot: loaded.snapshot,
              lastAccessBlocked: true,
            });
          }
          clearLocalDriveAttendanceStateForFolder(
            loaded.snapshot.groupAccess?.attendanceFolderId
          );
          setJoinedGroups(removeJoinedGroup(sheetId));
          const blockedMsg =
            localJoin.reason ??
            joinRequestStatus.reason ??
            'Este dispositivo fue vetado por el director del grupo y no tiene acceso al repertorio.';
          cleanSharedGroupUrlInSameTab();
          setPendingApprovalGroup(null);
          setPendingApprovalError(null);
          const fallback = getFallbackStageForAuthState();
          setStage(fallback);
          if (fallback === 'hub') setHubError(blockedMsg);
          else if (fallback === 'activation') setActivationNotice(blockedMsg);
          else setAuthError(blockedMsg);
          return;
        }

        const cleanTitle =
          cleanGroupTitle(loaded.title) ||
          cleanGroupTitle(sharePayload?.groupName || '') ||
          'GRUPO COMPARTIDO';
        const cleanInviteUrl = buildGroupInviteUrl(sheetId, cleanTitle, priorityFolderId);
        const snapshotWithJoin: AtrilRepertoireSnapshot = localJoin.entry
          ? {
              ...loaded.snapshot,
              groupAccess: upsertJoinedDeviceEntry(
                loaded.snapshot.groupAccess,
                localJoin.entry
              ),
            }
          : loaded.snapshot;
        const joinSyncIso = new Date().toISOString();
        saveGroupCache(sheetId, {
          title: cleanTitle,
          spreadsheetId: sheetId,
          spreadsheetUrl: buildDriveFileViewUrl(sheetId),
          isPublicReadOnly: true,
          snapshot: snapshotWithJoin,
          updatedAt: joinSyncIso,
          lastSyncedAt: joinSyncIso,
          lastAccessBlocked: false,
        });
        markGroupJoinedOnDevice(sheetId);
        setJoinedGroups(
          saveJoinedGroup({
            spreadsheetId: sheetId,
            name: cleanTitle,
            inviteLink: cleanInviteUrl,
            lastOpenedAt: joinSyncIso,
            joined: true,
            joinedAt: cached?.updatedAt || joinSyncIso,
          })
        );

        if (resolvedStatus === 'pending') {
          if (groupAccessGroupIdRef.current !== sheetId) {
            groupAccessGroupIdRef.current = sheetId;
            setGroupAccess(DEFAULT_GROUP_ACCESS);
            setJoinedDevices([]);
            setBlockedDevices([]);
          }
          pendingApprovalAutoRetryCountRef.current = 0;
          setPendingApprovalGroup({
            spreadsheetId: sheetId,
            groupName: cleanTitle,
            inviteLink: cleanInviteUrl,
            attendanceFolderId: priorityFolderId,
          });
          setIsAutoSyncingPendingApproval(Boolean(localJoin.attendanceError));
          setPendingApprovalError(localJoin.attendanceError ?? null);
          cleanSharedGroupUrlInSameTab();
          setStage('pending-approval');
          return;
        }

        groupAccessGroupIdRef.current = sheetId;
        applySnapshot(snapshotWithJoin, { lastSyncedAt: joinSyncIso });
        setJoinedDevices(snapshotWithJoin.groupAccess?.joinedDevices || []);
        setBlockedDevices(snapshotWithJoin.groupAccess?.blockedDevices || []);
        setSession({
          mode: 'join-group',
          isAdmin: false,
          userName: effectiveName.toUpperCase(),
          workspaceName: cleanTitle,
          spreadsheetId: sheetId,
          spreadsheetUrl: buildDriveFileViewUrl(sheetId),
          shareInviteUrl: cleanInviteUrl,
          isPublicReadOnly: true,
        });
        setWorkspaceSyncNotice(
          localJoin.attendanceError ? { message: localJoin.attendanceError } : null
        );
        setPendingApprovalGroup(null);
        setPendingApprovalError(null);
        cleanSharedGroupUrlInSameTab();
        setStage('workspace');
        return;
      } catch (err) {
        setJoinSyncStatusText(null);
        if (isTabSupersededRef.current) return;
        const exactReason = err instanceof Error && err.message ? err.message : '';
        const errStatus = err instanceof GoogleWorkspaceError ? err.status : 0;
        if (isGroupDeletedError(err)) {
          haltedJoinedSyncSheetIdRef.current = sheetId;
          setHaltedJoinedSyncSheetId(sheetId);
          evictDeletedGroupForMember(sheetId, 'El director eliminó este grupo');
          return;
        }
        const driveUrl = buildDriveFileViewUrl(sheetId);
        const clearNoticeMessage =
          errStatus === 403
            ? 'Permiso pendiente en Google Drive: aún se está confirmando el acceso público a este grupo.'
            : exactReason && exactReason.includes('drive.google.com')
              ? exactReason
              : exactReason || `No se pudo abrir el repertorio del grupo (${driveUrl}).`;
        if (cached && !cached.lastAccessBlocked) {
          if (await openAsCreatorIfOwner(cached.snapshot, cached.title)) {
            return;
          }
          const fallbackAccess = checkGroupJoinRequestStatus(
            cached.snapshot.groupAccess,
            activeUserEmail,
            deviceId
          );
          if (fallbackAccess.status !== 'blocked') {
            const cleanTitle = cleanGroupTitle(cached.title) || 'GRUPO COMPARTIDO';
            const cleanInviteUrl = buildGroupInviteUrl(sheetId, cleanTitle);
            if (fallbackAccess.status === 'pending') {
              setPendingApprovalGroup({
                spreadsheetId: sheetId,
                groupName: cleanTitle,
                inviteLink: cleanInviteUrl,
              });
              setPendingApprovalError(null);
              cleanSharedGroupUrlInSameTab();
              setStage('pending-approval');
              return;
            }
            applySnapshot(cached.snapshot, { lastSyncedAt: getCacheLastSyncedAt(cached) });
            setJoinedDevices(cached.snapshot.groupAccess?.joinedDevices || []);
            setBlockedDevices(cached.snapshot.groupAccess?.blockedDevices || []);
            setSession({
              mode: 'join-group',
              isAdmin: false,
              userName: effectiveName.toUpperCase(),
              workspaceName: cleanTitle,
              spreadsheetId: sheetId,
              spreadsheetUrl: buildDriveFileViewUrl(sheetId),
              shareInviteUrl: cleanInviteUrl,
              isPublicReadOnly: true,
            });
            setWorkspaceSyncNotice({ message: clearNoticeMessage });
            cleanSharedGroupUrlInSameTab();
            setStage('workspace');
            return;
          }
        }
        cleanSharedGroupUrlInSameTab();
        setHubError(clearNoticeMessage);
        return;
      } finally {
        setIsLoadingWorkspace(false);
      }
    }

    // No cache & offline: never grant automatic access without checking approvedDevices
    const optimisticTitle =
      cleanGroupTitle(sharePayload?.groupName || '') || 'GRUPO COMPARTIDO';
    const optimisticInviteUrl = buildGroupInviteUrl(sheetId, optimisticTitle);
    groupAccessGroupIdRef.current = sheetId;
    applySnapshot({
      songs: [],
      repertorios: {},
      ritmosOrder: [...DEFAULT_RITMOS_ORDER],
      groupAccess: DEFAULT_GROUP_ACCESS,
    });
    setJoinedDevices([]);
    setBlockedDevices([]);
    setPendingApprovalGroup({
      spreadsheetId: sheetId,
      groupName: optimisticTitle,
      inviteLink: optimisticInviteUrl,
    });
    setPendingApprovalError(
      'Sin conexión a internet para verificar si tu acceso fue aprobado por el director.'
    );
    cleanSharedGroupUrlInSameTab();
    setStage('pending-approval');
    void verifyAndApplyJoin;
  };

  const syncSnapshotToCloud = async (
    targetSession: WorkspaceSession | null,
    nextSnapshot: AtrilRepertoireSnapshot,
    deletedSongBackup?: Song,
    options?: {
      userInitiated?: boolean;
      verifyTokenBeforeWrite?: boolean;
      allowInteractiveFallback?: boolean;
    }
  ) => {
    if (!targetSession || targetSession.isDemo) return;
    const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
    const authUser = getCurrentAuthUser();
    const emailHint = authUser?.email || boundAccount?.email || null;
    const liveToken = await getFreshDriveAccessToken({
      emailHint,
      userInitiated: Boolean(options?.userInitiated),
      verifyLive: Boolean(options?.verifyTokenBeforeWrite),
      allowInteractiveFallback: Boolean(options?.allowInteractiveFallback),
    });
    const canSyncDrive = Boolean(liveToken) && !isOfflineNow;

    persistSnapshotToCache(targetSession, nextSnapshot, true);

    if (!canSyncDrive || !liveToken) {
      if (
        !isOfflineNow &&
        (targetSession.mode === 'personal' || targetSession.mode === 'create-group')
      ) {
        setNeedsGoogleReconnect(true);
        setWorkspaceSyncNotice({
          message:
            'Cambios guardados en tu equipo. Toca "Reconectar Drive" para subirlos a la nube.',
          needsReconnect: true,
        });
      }
      if (options?.verifyTokenBeforeWrite) {
        throw new Error(
          'Tu sesión de Google Drive expiró. Reconecta tu cuenta para actualizar el grupo en Google Drive.'
        );
      }
      return;
    }

    const executeDriveSave = async (tok: string): Promise<void> => {
      if (targetSession.mode === 'personal') {
        let sheetId = targetSession.spreadsheetId;
        let sheetUrl = targetSession.spreadsheetUrl;
        let snapshotToSave = nextSnapshot;
        let resolvedSession = targetSession;

        if (!sheetId) {
          const { sheet, createdNew } = await findOrCreatePersonalSpreadsheet(tok);
          sheetId = sheet.id;
          sheetUrl =
            sheet.webViewLink ?? buildDriveFileViewUrl(sheet.id);
          if (!createdNew) {
            const loaded = await loadSpreadsheetSnapshot(tok, sheetId);
            const personalCached = loadPersonalCache();
            snapshotToSave = reconcileAtrilSnapshots({
              base: personalCached?.syncedSnapshot,
              local: nextSnapshot,
              cloud: loaded.snapshot,
              hasLocalPendingChanges: true,
            }).merged;
          }
          resolvedSession = {
            ...targetSession,
            spreadsheetId: sheetId,
            spreadsheetUrl: sheetUrl,
          };
          if (activeWorkspaceKeyRef.current === 'personal:main') {
            setSession((prev) =>
              prev && prev.mode === 'personal'
                ? { ...prev, spreadsheetId: sheetId, spreadsheetUrl: sheetUrl }
                : prev
            );
          }
        }

        const syncedNow = new Date().toISOString();
        await saveSpreadsheetSnapshot(tok, sheetId, snapshotToSave, deletedSongBackup);
        persistSnapshotToCache(
          resolvedSession,
          snapshotToSave,
          false,
          snapshotToSave,
          syncedNow
        );
      } else if (targetSession.mode === 'create-group') {
        const rawId = targetSession.spreadsheetId;
        const mappedId = rawId ? promotedGroupIdMapRef.current[rawId] : undefined;
        const effectiveId = mappedId || rawId;
        if (
          (rawId && deletedGroupIdsRef.current.has(rawId)) ||
          (effectiveId && deletedGroupIdsRef.current.has(effectiveId))
        ) {
          return;
        }

        if (!effectiveId || isLocalPendingGroupId(effectiveId)) {
          const { sheet, resolvedSnapshot, isPublicReadOnly } =
            await promoteLocalGroupToDriveSingleFlight({
              token: tok,
              localId: effectiveId,
              groupName: targetSession.workspaceName,
              snapshot: nextSnapshot,
              deletedSongBackup,
            });
          const sheetUrl =
            sheet.webViewLink ?? buildDriveFileViewUrl(sheet.id);
          const resolvedSession: WorkspaceSession = {
            ...targetSession,
            spreadsheetId: sheet.id,
            spreadsheetUrl: sheetUrl,
            shareInviteUrl: buildGroupInviteUrl(sheet.id, targetSession.workspaceName),
            isPublicReadOnly,
          };
          const syncedNow = new Date().toISOString();
          persistSnapshotToCache(
            resolvedSession,
            resolvedSnapshot,
            false,
            resolvedSnapshot,
            syncedNow
          );
        } else {
          await saveSpreadsheetSnapshot(tok, effectiveId, nextSnapshot, deletedSongBackup);
          let isPublicReadOnly = Boolean(targetSession.isPublicReadOnly);
          if (!isPublicReadOnly && !nextSnapshot.groupAccess?.restrictedToMembers) {
            try {
              const effAttId = (nextSnapshot.groupAccess?.attendanceFolderId || '').trim();
              const effPermOk = effAttId
                ? await grantAnyoneWriterPermission(tok, effAttId, { throwOnError: true })
                : false;
              if (effPermOk) {
                await enableGroupLinkSharing(tok, effectiveId);
                isPublicReadOnly = true;
                if (activeWorkspaceKeyRef.current === `create-group:${effectiveId}`) {
                  setSession((prev) =>
                    prev && prev.mode === 'create-group' && prev.spreadsheetId === effectiveId
                      ? { ...prev, isPublicReadOnly: true }
                      : prev
                  );
                }
              }
            } catch {
              // keep existing sharing flag if Drive permissions request fails
            }
          }
          const resolvedSession: WorkspaceSession = {
            ...targetSession,
            spreadsheetId: effectiveId,
            spreadsheetUrl:
              targetSession.spreadsheetUrl ??
              buildDriveFileViewUrl(effectiveId),
            shareInviteUrl:
              targetSession.shareInviteUrl ??
              buildGroupInviteUrl(effectiveId, targetSession.workspaceName),
            isPublicReadOnly,
          };
          const syncedNow = new Date().toISOString();
          persistSnapshotToCache(
            resolvedSession,
            nextSnapshot,
            false,
            nextSnapshot,
            syncedNow
          );
        }
      }
    };

    try {
      await executeDriveSave(liveToken);
    } catch (err) {
      if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 403)) {
        invalidateAccessToken();
        accessTokenRef.current = null;
        setAccessToken(null);

        const refreshedToken = await getFreshDriveAccessToken({
          force: true,
          emailHint,
          userInitiated: Boolean(options?.userInitiated),
          allowInteractiveFallback: Boolean(options?.allowInteractiveFallback),
        });
        if (refreshedToken) {
          try {
            await executeDriveSave(refreshedToken);
            return;
          } catch (retryErr) {
            if (
              retryErr instanceof GoogleWorkspaceError &&
              (retryErr.status === 401 || retryErr.status === 403)
            ) {
              invalidateAccessToken();
              accessTokenRef.current = null;
              setAccessToken(null);
              setNeedsGoogleReconnect(true);
            }
            throw retryErr;
          }
        }
        setNeedsGoogleReconnect(true);
      }
      throw err;
    }
  };

  const syncSnapshotToDrive = async (
    nextSnapshot: AtrilRepertoireSnapshot,
    deletedSongBackup?: Song
  ) => {
    await syncSnapshotToCloud(sessionRef.current || session, nextSnapshot, deletedSongBackup);
  };

  const flushCoalescedCloudSync = () => {
    if (isTabSupersededRef.current) return;
    const latest = latestPendingSnapshotRef.current;
    if (!latest) return;
    latestPendingSnapshotRef.current = null;

    const { session: rawSession, snapshot: nextSnapshot, deletedSongBackup } = latest;
    const mappedId = rawSession.spreadsheetId
      ? promotedGroupIdMapRef.current[rawSession.spreadsheetId]
      : undefined;
    const sessionCopy =
      mappedId && mappedId !== rawSession.spreadsheetId
        ? {
            ...rawSession,
            spreadsheetId: mappedId,
            spreadsheetUrl: buildDriveFileViewUrl(mappedId),
            shareInviteUrl: buildGroupInviteUrl(mappedId, rawSession.workspaceName),
          }
        : rawSession;

    pendingSyncCountRef.current += 1;
    setIsSyncing(true);

    const run = syncQueueRef.current
      .catch(() => {})
      .then(() => syncSnapshotToCloud(sessionCopy, nextSnapshot, deletedSongBackup));

    syncQueueRef.current = run
      .catch((err) => {
        persistSnapshotToCache(sessionCopy, nextSnapshot, true);
        if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 403)) {
          invalidateAccessToken();
          setAccessToken(null);
          setNeedsGoogleReconnect(true);
          setWorkspaceSyncNotice({
            message:
              'Cambios guardados en tu equipo. Toca "Reconectar Drive" para subirlos a la nube.',
            needsReconnect: true,
          });
        }
      })
      .finally(() => {
        pendingSyncCountRef.current = Math.max(0, pendingSyncCountRef.current - 1);
        if (pendingSyncCountRef.current === 0) {
          setIsSyncing(false);
        }
        if (latestPendingSnapshotRef.current && !isTabSupersededRef.current) {
          flushCoalescedCloudSync();
        }
      });
  };

  const queueBackgroundSync = (
    nextSnapshot: AtrilRepertoireSnapshot,
    deletedSongBackup?: Song
  ) => {
    if (isTabSupersededRef.current) return;
    const activeSession = sessionRef.current || session;
    if (!activeSession) return;
    const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
    const liveToken = accessTokenRef.current || accessToken;
    const hasBoundEmail = Boolean(getCurrentAuthUser()?.email || boundAccountRef.current?.email);
    const canTryCloudSync =
      (activeSession.mode === 'personal' || activeSession.mode === 'create-group') &&
      !activeSession.isDemo &&
      !isOfflineNow &&
      Boolean(liveToken || hasBoundEmail);

    // Always preserve pendingSync: true locally until Drive upload actually confirms success
    persistSnapshotToCache(activeSession, nextSnapshot, true);

    if (!canTryCloudSync) {
      return;
    }

    latestPendingSnapshotRef.current = {
      session: activeSession,
      snapshot: nextSnapshot,
      deletedSongBackup,
    };

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    const coalesceDelayMs = activeSession.mode === 'create-group' ? 120 : 300;
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      flushCoalescedCloudSync();
    }, coalesceDelayMs);
  };

  handleJoinGroupRef.current = handleJoinGroup;

  const autoSync401RetriedRef = useRef(false);

  const runAutoBackgroundSync = useCallback(
    async (forceRefreshHub = false) => {
      if (isTabSupersededRef.current) return;
      if (isAutoSyncRunningRef.current) {
        queuedAutoSyncRef.current = true;
        return;
      }
      const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (isOfflineNow) return;

      const emailHint =
        boundAccountRef.current?.email || getCurrentAuthUser()?.email || null;
      const tok = await getFreshDriveAccessToken({ emailHint });
      if (!tok) return;

      if (reconnectRetryTimerRef.current) {
        clearTimeout(reconnectRetryTimerRef.current);
        reconnectRetryTimerRef.current = null;
      }

      const rateState = getSheetsRateLimitState();
      if (rateState.isCoolingDown) {
        if (!rateLimitBackoffTimerRef.current) {
          rateLimitBackoffTimerRef.current = setTimeout(() => {
            rateLimitBackoffTimerRef.current = null;
            void runAutoBackgroundSync(forceRefreshHub);
          }, rateState.remainingMs + 250);
        }
        return;
      }

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        flushCoalescedCloudSync();
      }

      await syncQueueRef.current.catch(() => {});
      if (!forceRefreshHub && !hasPendingCloudSync()) {
        reconnectRetryAttemptRef.current = 0;
        autoSync401RetriedRef.current = false;
        return;
      }

      isAutoSyncRunningRef.current = true;
      setIsSyncing(true);
      try {
        const liveAuthUser = getCurrentAuthUser();
        const { migratedMap } = await migratePendingLocalWorkspacesToDrive(
          tok,
          liveAuthUser,
          deviceIdRef.current || 'DEV-LOCAL',
          {
            syncAllCachedGroups: false,
            verifyDriveFileStatuses: forceRefreshHub,
          }
        );
        autoSync401RetriedRef.current = false;

        const currentSess = sessionRef.current;
        if (currentSess && !currentSess.isDemo) {
          if (currentSess.mode === 'personal') {
            const personalCached = loadPersonalCache();
            if (personalCached && activeWorkspaceKeyRef.current === 'personal:main') {
              applySnapshot(personalCached.snapshot, {
                lastSyncedAt: getCacheLastSyncedAt(personalCached),
              });
              setSession((prev) =>
                prev && prev.mode === 'personal'
                  ? {
                      ...prev,
                      spreadsheetId: personalCached.spreadsheetId ?? prev.spreadsheetId,
                      spreadsheetUrl: personalCached.spreadsheetUrl ?? prev.spreadsheetUrl,
                    }
                  : prev
              );
            }
          } else if (currentSess.mode === 'create-group' && currentSess.spreadsheetId) {
            const promotedSheet = migratedMap.get(currentSess.spreadsheetId);
            const resolvedId =
              promotedSheet?.id ??
              promotedGroupIdMapRef.current[currentSess.spreadsheetId] ??
              currentSess.spreadsheetId;
            const refreshedGroup = loadGroupCache(resolvedId);
            if (refreshedGroup) {
              if (promotedSheet || resolvedId !== currentSess.spreadsheetId) {
                activeWorkspaceKeyRef.current = `create-group:${resolvedId}`;
              }
              applySnapshot(refreshedGroup.snapshot, {
                lastSyncedAt: getCacheLastSyncedAt(refreshedGroup),
              });
              setJoinedDevices(refreshedGroup.snapshot.groupAccess?.joinedDevices || []);
              setBlockedDevices(refreshedGroup.snapshot.groupAccess?.blockedDevices || []);
              setSession((prev) =>
                prev && prev.mode === 'create-group'
                  ? {
                      ...prev,
                      spreadsheetId: resolvedId,
                      spreadsheetUrl: refreshedGroup.spreadsheetUrl ?? prev.spreadsheetUrl,
                      shareInviteUrl: isLocalPendingGroupId(resolvedId)
                        ? null
                        : buildGroupInviteUrl(resolvedId, refreshedGroup.title || prev.workspaceName),
                      isPublicReadOnly: Boolean(refreshedGroup.isPublicReadOnly),
                    }
                  : prev
              );
            }
          }
        }
      } catch (err) {
        if (err instanceof GoogleWorkspaceError && err.status === 401) {
          invalidateAccessToken();
          setAccessToken(null);
          autoSync401RetriedRef.current = true;
          queuedAutoSyncRef.current = false;
          reconnectRetryAttemptRef.current = 3;
          if (hasPendingCloudSync()) {
            setNeedsGoogleReconnect(true);
          }
        } else if (
          (err instanceof GoogleWorkspaceError &&
            (err.status === 403 || err.status === 404 || err.status === 410)) ||
          isGroupDeletedError(err)
        ) {
          autoSync401RetriedRef.current = true;
          queuedAutoSyncRef.current = false;
          reconnectRetryAttemptRef.current = 3;
          setWorkspaceSyncNotice({
            message:
              err instanceof GoogleWorkspaceError && err.status === 403
                ? 'Se detuvo la sincronización automática por falta de permisos (403).'
                : 'No se encontró el archivo del repertorio en la nube (404). Se detuvieron los reintentos automáticos.',
          });
        } else if (err instanceof GoogleWorkspaceError && err.status === 429) {
          const waitMs = Math.max(4_000, err.retryAfterMs ?? getSheetsRateLimitState().remainingMs);
          if (!rateLimitBackoffTimerRef.current && hasPendingCloudSync()) {
            rateLimitBackoffTimerRef.current = setTimeout(() => {
              rateLimitBackoffTimerRef.current = null;
              void runAutoBackgroundSync(false);
            }, waitMs + 250);
          }
        }
      } finally {
        isAutoSyncRunningRef.current = false;
        if (pendingSyncCountRef.current === 0) {
          setIsSyncing(false);
        }
        const stillOnline =
          !isTabSupersededRef.current &&
          (typeof navigator === 'undefined' || navigator.onLine !== false);
        if (queuedAutoSyncRef.current && stillOnline) {
          queuedAutoSyncRef.current = false;
          void runAutoBackgroundSync(false);
        } else if (
          stillOnline &&
          hasPendingCloudSync() &&
          !getSheetsRateLimitState().isCoolingDown &&
          !autoSync401RetriedRef.current
        ) {
          if (reconnectRetryAttemptRef.current < 3 && !reconnectRetryTimerRef.current) {
            const retryDelays = [3000, 8000, 15000];
            const delayMs = retryDelays[reconnectRetryAttemptRef.current] ?? 15000;
            reconnectRetryAttemptRef.current += 1;
            reconnectRetryTimerRef.current = setTimeout(() => {
              reconnectRetryTimerRef.current = null;
              if (!isTabSupersededRef.current) {
                void runAutoBackgroundSync(false);
              }
            }, delayMs);
          }
        } else {
          reconnectRetryAttemptRef.current = 0;
        }
      }
    },
    [migratePendingLocalWorkspacesToDrive]
  );

  runAutoBackgroundSyncRef.current = runAutoBackgroundSync;

  // Background fetch of dynamic support phone (?action=getConfig) on startup, support/activation/contact views, and reconnect
  useEffect(() => {
    if (isTabSuperseded || !isOnline) return;
    if (
      stage === 'loading' ||
      stage === 'activation' ||
      stage === 'google-connect' ||
      stage === 'hub' ||
      licenseModalOpen
    ) {
      refreshSupportPhoneInBackground(2_000);
    }
  }, [isTabSuperseded, isOnline, stage, licenseModalOpen, refreshSupportPhoneInBackground]);

  useEffect(() => {
    const onFocusOrVisible = () => {
      if (isTabSupersededRef.current) return;
      if (document.visibilityState === 'hidden') return;
      refreshSupportPhoneInBackground(15_000);
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [refreshSupportPhoneInBackground]);

  const hasAccessToken = Boolean(accessToken);

  const lastHubDriveRefreshAtRef = useRef(0);

  useEffect(() => {
    if (isTabSuperseded || !isOnline) {
      hasRefreshedHubFromDriveRef.current = false;
      queuedAutoSyncRef.current = false;
      autoSync401RetriedRef.current = false;
      if (reconnectRetryTimerRef.current) {
        clearTimeout(reconnectRetryTimerRef.current);
        reconnectRetryTimerRef.current = null;
      }
      return;
    }
    if (stage !== 'hub' && stage !== 'workspace') return;
    if (autoSync401RetriedRef.current) return;
    reconnectRetryAttemptRef.current = 0;
    const now = Date.now();
    const shouldRefreshHubGroups =
      hasAccessToken &&
      (!hasRefreshedHubFromDriveRef.current ||
        (stage === 'hub' && now - lastHubDriveRefreshAtRef.current > 5_000));
    if (shouldRefreshHubGroups) {
      hasRefreshedHubFromDriveRef.current = true;
      lastHubDriveRefreshAtRef.current = now;
    }
    void runAutoBackgroundSync(shouldRefreshHubGroups).catch(() => {});
  }, [isTabSuperseded, isOnline, hasAccessToken, stage, runAutoBackgroundSync]);

  useEffect(() => {
    if (isTabSuperseded || !isOnline || !hasAccessToken || stage !== 'hub') return;
    const onHubFocusOrVisible = () => {
      if (isTabSupersededRef.current) return;
      if (document.visibilityState === 'hidden') return;
      if (stageRef.current !== 'hub') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (now - lastHubDriveRefreshAtRef.current < 8_000) return;
      lastHubDriveRefreshAtRef.current = now;
      void runAutoBackgroundSync(true).catch(() => {});
    };
    window.addEventListener('focus', onHubFocusOrVisible);
    document.addEventListener('visibilitychange', onHubFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onHubFocusOrVisible);
      document.removeEventListener('visibilitychange', onHubFocusOrVisible);
    };
  }, [isTabSuperseded, isOnline, hasAccessToken, stage, runAutoBackgroundSync]);

  useEffect(() => {
    if (stage !== 'workspace') {
      haltedJoinedSyncSheetIdRef.current = null;
      setHaltedJoinedSyncSheetId(null);
    }
  }, [stage]);

  const syncJoinedGroupInBackground = useCallback(
    async (reason: 'open' | 'focus' | 'online' | 'poll') => {
      if (isTabSupersededRef.current) return;
      const currentSess = sessionRef.current;
      if (
        stageRef.current !== 'workspace' ||
        !currentSess ||
        currentSess.mode !== 'join-group' ||
        currentSess.isDemo ||
        !currentSess.spreadsheetId
      ) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (isJoinedSyncInFlightRef.current) return;

      const now = Date.now();
      if (reason !== 'online' && reason !== 'open' && now < joinedSyncCooldownUntilRef.current) {
        return;
      }
      const rateState = getSheetsRateLimitState();
      if (rateState.isCoolingDown) {
        joinedSyncCooldownUntilRef.current = now + rateState.remainingMs;
        return;
      }

      if (reason !== 'online' && reason !== 'open' && now - lastJoinedSyncAtRef.current < 4_000) {
        return;
      }

      const sheetId = currentSess.spreadsheetId;
      if (haltedJoinedSyncSheetIdRef.current === sheetId) return;
      const minIntervalMs =
        reason === 'online' ? 2_000 : reason === 'open' ? 0 : reason === 'poll' ? 14_000 : 4_000;

      isJoinedSyncInFlightRef.current = true;
      lastJoinedSyncAtRef.current = now;
      try {
        const loaded = await loadPublicGroupSpreadsheet(sheetId, null, {
          forceRefresh: true,
          preferPublicFirst: true,
          skipTitleProbe: reason === 'poll',
          minIntervalMs,
        });

        warnedJoinedSyncErrorKeyRef.current = '';
        if (isTabSupersededRef.current) return;
        const activeAfterFetch = sessionRef.current;
        if (
          stageRef.current !== 'workspace' ||
          !activeAfterFetch ||
          activeAfterFetch.mode !== 'join-group' ||
          activeAfterFetch.spreadsheetId !== sheetId
        ) {
          return;
        }

        const guestEmailForCheck =
          boundAccountRef.current?.email ??
          getCurrentAuthUser()?.email ??
          getStoredDriveUserEmail() ??
          null;
        const accessStatus = checkGroupJoinRequestStatus(
          loaded.snapshot.groupAccess,
          guestEmailForCheck,
          deviceIdRef.current
        );
        if (accessStatus.status === 'blocked') {
          const existingCache = loadGroupCache(sheetId);
          if (existingCache) {
            saveGroupCache(sheetId, { ...existingCache, lastAccessBlocked: true });
          }
          clearLocalDriveAttendanceStateForFolder(
            loaded.snapshot.groupAccess?.attendanceFolderId
          );
          setJoinedGroups(removeJoinedGroup(sheetId));
          const blockedMsg =
            accessStatus.reason ??
            'El administrador retiró la autorización de este dispositivo.';
          const fallback = getFallbackStageForAuthState();
          activeWorkspaceKeyRef.current = '';
          setShareModalOpen(false);
          setTrashSummaryModalOpen(false);
          setSession(null);
          setStage(fallback);
          if (fallback === 'hub') {
            setHubError(blockedMsg);
          } else if (fallback === 'activation') {
            setActivationNotice(blockedMsg);
          } else {
            setAuthError(blockedMsg);
          }
          return;
        }
        if (accessStatus.status === 'pending') {
          const existingCache = loadGroupCache(sheetId);
          const resolvedTitle =
            cleanGroupTitle(loaded.title) ||
            existingCache?.title ||
            activeAfterFetch.workspaceName;
          const cleanInviteUrl = buildGroupInviteUrl(sheetId, resolvedTitle);
          activeWorkspaceKeyRef.current = '';
          setShareModalOpen(false);
          setTrashSummaryModalOpen(false);
          setSession(null);
          setPendingApprovalGroup({
            spreadsheetId: sheetId,
            groupName: resolvedTitle,
            inviteLink: cleanInviteUrl,
          });
          setPendingApprovalError(null);
          setStage('pending-approval');
          return;
        }

        const guestDevId = (deviceIdRef.current || '').trim().toUpperCase();
        const joinRegKey = `${sheetId}:${guestDevId}`;
        const attendanceFolderId = (loaded.snapshot.groupAccess?.attendanceFolderId || '').trim();
        const liveGuestTok = (accessTokenRef.current || '').trim();
        if (
          guestDevId &&
          attendanceFolderId &&
          liveGuestTok &&
          !registeredSessionJoinsRef.current.has(joinRegKey)
        ) {
          registeredSessionJoinsRef.current.add(joinRegKey);
          const guestUserAgent = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
          const boundDisp = boundAccountRef.current?.displayName || '';
          const nonEmailBoundDisp = boundDisp && !boundDisp.includes('@') ? boundDisp : '';
          const guestPreferredName =
            getCurrentAuthUser()?.displayName ||
            nonEmailBoundDisp ||
            loadMemberDisplayName() ||
            activeAfterFetch.userName;
          void registerGuestDriveAttendance({
            accessToken: liveGuestTok,
            attendanceFolderId,
            deviceId: guestDevId,
            name: guestPreferredName,
            email: boundAccountRef.current?.email ?? getCurrentAuthUser()?.email ?? undefined,
            status: 'approved',
            userAgent: guestUserAgent,
          }).catch(() => {});
        }

        const syncedIso = new Date().toISOString();
        setLastDriveSyncAt(syncedIso);
        if (!areSnapshotsEqual(currentSnapshotRef.current, loaded.snapshot)) {
          const existingCache = loadGroupCache(sheetId);
          const resolvedTitle =
            cleanGroupTitle(loaded.title) && loaded.title !== 'Grupo Compartido - Atril'
              ? cleanGroupTitle(loaded.title)
              : existingCache?.title || activeAfterFetch.workspaceName;
          const cleanInviteUrl = buildGroupInviteUrl(sheetId, resolvedTitle);
          saveGroupCache(sheetId, {
            title: resolvedTitle,
            spreadsheetId: sheetId,
            spreadsheetUrl:
              existingCache?.spreadsheetUrl ??
              buildDriveFileViewUrl(sheetId),
            isPublicReadOnly: true,
            snapshot: loaded.snapshot,
            updatedAt: syncedIso,
            lastSyncedAt: syncedIso,
            lastAccessBlocked: false,
          });
          setJoinedGroups(
            saveJoinedGroup({
              spreadsheetId: sheetId,
              name: resolvedTitle,
              inviteLink: cleanInviteUrl,
              lastOpenedAt: syncedIso,
            })
          );
          applySnapshot(loaded.snapshot, { lastSyncedAt: syncedIso });
          setJoinedDevices(loaded.snapshot.groupAccess?.joinedDevices || []);
          setBlockedDevices(loaded.snapshot.groupAccess?.blockedDevices || []);
          if (resolvedTitle && resolvedTitle !== activeAfterFetch.workspaceName) {
            setSession((prev) =>
              prev &&
              prev.mode === 'join-group' &&
              prev.spreadsheetId === sheetId &&
              prev.workspaceName !== resolvedTitle
                ? { ...prev, workspaceName: resolvedTitle }
                : prev
            );
          }
        }
      } catch (err) {
        if (isTabSupersededRef.current) return;
        const errStatus = err instanceof GoogleWorkspaceError ? err.status : 0;
        if (isGroupDeletedError(err)) {
          warnedJoinedSyncErrorKeyRef.current = '';
          haltedJoinedSyncSheetIdRef.current = sheetId;
          setHaltedJoinedSyncSheetId(sheetId);
          evictDeletedGroupForMember(sheetId, 'El director eliminó este grupo');
          return;
        }
        if (errStatus === 403 || errStatus === 502 || errStatus === 503 || errStatus === 0) {
          // Keep current session and cached repertoire; warn once and apply a long cooldown.
          joinedSyncCooldownUntilRef.current = Date.now() + 60_000;
          const warnKey = `${sheetId}:${errStatus}`;
          if (warnedJoinedSyncErrorKeyRef.current !== warnKey) {
            warnedJoinedSyncErrorKeyRef.current = warnKey;
            console.warn(
              `[ATRIL] Sincronización de grupo pausada temporalmente (${errStatus || 'CORS/red'}): ${sheetId}`
            );
            if (errStatus === 403) {
              setWorkspaceSyncNotice({
                message:
                  'Permiso pendiente en Google Drive: aún se está confirmando el acceso público al grupo.',
              });
            }
          }
          return;
        }
        if (err instanceof GoogleWorkspaceError && err.status === 429) {
          const waitMs = Math.max(10_000, err.retryAfterMs ?? getSheetsRateLimitState().remainingMs);
          joinedSyncCooldownUntilRef.current = Date.now() + waitMs;
        }
      } finally {
        isJoinedSyncInFlightRef.current = false;
      }
    },
    [evictDeletedGroupForMember]
  );

  const prevJoinedIsOnlineRef = useRef(isOnline);

  // Automatic member sync when regaining focus, visibility, connectivity, or periodic 18s poll
  useEffect(() => {
    const wasOffline = !prevJoinedIsOnlineRef.current;
    prevJoinedIsOnlineRef.current = isOnline;

    if (
      isTabSuperseded ||
      stage !== 'workspace' ||
      !session ||
      session.mode !== 'join-group' ||
      session.isDemo ||
      !session.spreadsheetId ||
      haltedJoinedSyncSheetId === session.spreadsheetId
    ) {
      return;
    }

    if (wasOffline && isOnline) {
      void syncJoinedGroupInBackground('online');
    }

    const handleWindowFocus = () => {
      if (isTabSupersededRef.current) return;
      void syncJoinedGroupInBackground('focus');
    };
    const handleVisibilityChange = () => {
      if (isTabSupersededRef.current) return;
      if (document.visibilityState === 'visible') {
        void syncJoinedGroupInBackground('focus');
      }
    };
    const handleOnlineReconnect = () => {
      if (isTabSupersededRef.current) return;
      void syncJoinedGroupInBackground('online');
    };

    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnlineReconnect);

    const pollInterval = window.setInterval(() => {
      if (isTabSupersededRef.current) return;
      if (document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void syncJoinedGroupInBackground('poll');
    }, 18_000);

    return () => {
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnlineReconnect);
      window.clearInterval(pollInterval);
    };
  }, [
    isTabSuperseded,
    stage,
    session?.mode,
    session?.isDemo,
    session?.spreadsheetId,
    isOnline,
    haltedJoinedSyncSheetId,
    syncJoinedGroupInBackground,
  ]);

  const checkPendingApprovalStatus = useCallback(
    async (manual = false) => {
      const target = pendingApprovalGroupRef.current;
      if (!target || isTabSupersededRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (manual) {
          setPendingApprovalError('Sin conexión a internet para verificar la aprobación.');
        }
        return;
      }
      if (manual) {
        setIsCheckingPendingApproval(true);
        setPendingApprovalError(null);
      }
      try {
        const loaded = await loadPublicGroupSpreadsheet(
          target.spreadsheetId,
          null,
          {
            forceRefresh: true,
            preferPublicFirst: true,
            clearErrorHalt: true,
          }
        );
        if (isTabSupersededRef.current || !pendingApprovalGroupRef.current) return;
        const activeUser = getCurrentAuthUser();
        const guestEmail =
          (
            activeUser?.email ||
            boundAccountRef.current?.email ||
            googleUser?.email ||
            getStoredDriveUserEmail() ||
            ''
          )
            .trim()
            .toLowerCase() || null;
        const devId = (deviceIdRef.current || '').trim().toUpperCase();
        const priorityFolderId =
          target.attendanceFolderId ||
          loaded.snapshot.groupAccess?.attendanceFolderId ||
          null;
        const requestStatus = checkGroupJoinRequestStatus(
          loaded.snapshot.groupAccess,
          guestEmail,
          devId
        );
        if (requestStatus.status === 'blocked') {
          const cached = loadGroupCache(target.spreadsheetId);
          if (cached) {
            saveGroupCache(target.spreadsheetId, {
              ...cached,
              snapshot: loaded.snapshot,
              lastAccessBlocked: true,
            });
          }
          clearLocalDriveAttendanceStateForFolder(priorityFolderId);
          setJoinedGroups(removeJoinedGroup(target.spreadsheetId));
          setPendingApprovalGroup(null);
          setPendingApprovalError(null);
          setIsAutoSyncingPendingApproval(false);
          pendingApprovalAutoRetryCountRef.current = 0;
          const blockedMsg =
            requestStatus.reason ??
            'Tu solicitud fue rechazada o este dispositivo fue vetado por el director.';
          const fallback = getFallbackStageForAuthState();
          setStage(fallback);
          if (fallback === 'hub') setHubError(blockedMsg);
          else if (fallback === 'activation') setActivationNotice(blockedMsg);
          else setAuthError(blockedMsg);
          return;
        }
        if (requestStatus.status === 'approved') {
          const rawBoundDisp =
            boundAccountRef.current?.displayName &&
            !boundAccountRef.current.displayName.includes('@')
              ? boundAccountRef.current.displayName
              : '';
          const preferredName = (
            activeUser?.displayName ||
            googleUser?.displayName ||
            rawBoundDisp ||
            loadMemberDisplayName() ||
            ''
          ).trim();
          const shortMemberName = preferredName
            ? resolveGuestDisplayLabel(preferredName).name
            : getFriendlyDeviceLabel('');
          const liveTok =
            accessTokenRef.current ||
            (await getFreshDriveAccessToken({
              emailHint: guestEmail,
              userInitiated: false,
            }).catch(() => null));
          const serverJoin = await registerDeviceJoinToGroup(
            target.spreadsheetId,
            devId,
            preferredName || shortMemberName,
            guestEmail ?? undefined,
            {
              groupOwnerUid: loaded.snapshot.groupAccess?.ownerUid,
              snapshot: loaded.snapshot,
              accessToken: liveTok,
              attendanceFolderId: priorityFolderId,
              authUser: activeUser,
              forceRemoteWrite: Boolean(liveTok),
              status: 'approved',
            }
          );
          const cleanTitle =
            cleanGroupTitle(loaded.title) || target.groupName || 'GRUPO COMPARTIDO';
          const cleanInviteUrl = buildGroupInviteUrl(
            target.spreadsheetId,
            cleanTitle,
            priorityFolderId
          );
          const snapshotWithJoin: AtrilRepertoireSnapshot = serverJoin.entry
            ? {
                ...loaded.snapshot,
                groupAccess: upsertJoinedDeviceEntry(
                  loaded.snapshot.groupAccess,
                  serverJoin.entry
                ),
              }
            : loaded.snapshot;
          const nowIso = new Date().toISOString();
          saveGroupCache(target.spreadsheetId, {
            title: cleanTitle,
            spreadsheetId: target.spreadsheetId,
            spreadsheetUrl: buildDriveFileViewUrl(target.spreadsheetId),
            isPublicReadOnly: true,
            snapshot: snapshotWithJoin,
            updatedAt: nowIso,
            lastSyncedAt: nowIso,
            lastAccessBlocked: false,
          });
          markGroupJoinedOnDevice(target.spreadsheetId);
          setJoinedGroups(
            saveJoinedGroup({
              spreadsheetId: target.spreadsheetId,
              name: cleanTitle,
              inviteLink: cleanInviteUrl,
              lastOpenedAt: nowIso,
              joined: true,
            })
          );
          activeWorkspaceKeyRef.current = `join-group:${target.spreadsheetId}`;
          groupAccessGroupIdRef.current = target.spreadsheetId;
          setSongs(snapshotWithJoin.songs);
          setRepertorios(snapshotWithJoin.repertorios);
          setRitmosOrder(snapshotWithJoin.ritmosOrder);
          setGroupAccess(snapshotWithJoin.groupAccess ?? DEFAULT_GROUP_ACCESS);
          setTrash(snapshotWithJoin.trash ?? []);
          setLastDriveSyncAt(nowIso);
          setJoinedDevices(snapshotWithJoin.groupAccess?.joinedDevices || []);
          setBlockedDevices(snapshotWithJoin.groupAccess?.blockedDevices || []);
          setSession({
            mode: 'join-group',
            isAdmin: false,
            userName: (serverJoin.entry?.name || shortMemberName).toUpperCase(),
            workspaceName: cleanTitle,
            spreadsheetId: target.spreadsheetId,
            spreadsheetUrl: buildDriveFileViewUrl(target.spreadsheetId),
            shareInviteUrl: cleanInviteUrl,
            isPublicReadOnly: true,
          });
          setPendingApprovalGroup(null);
          setPendingApprovalError(null);
          setIsAutoSyncingPendingApproval(false);
          pendingApprovalAutoRetryCountRef.current = 0;
          setWorkspaceSyncNotice(
            serverJoin.attendanceError ? { message: serverJoin.attendanceError } : null
          );
          setStage('workspace');
          return;
        }
        // Still pending: retry registering attendance silently if needed during auto-sync
        if (priorityFolderId && isAutoSyncingPendingApprovalRef.current) {
          const liveTok =
            accessTokenRef.current ||
            (await getFreshDriveAccessToken({
              emailHint: guestEmail,
              userInitiated: false,
            }).catch(() => null));
          const rawBoundDisp =
            boundAccountRef.current?.displayName &&
            !boundAccountRef.current.displayName.includes('@')
              ? boundAccountRef.current.displayName
              : '';
          const preferredName = (
            activeUser?.displayName ||
            googleUser?.displayName ||
            rawBoundDisp ||
            loadMemberDisplayName() ||
            ''
          ).trim();
          const retryJoin = await registerDeviceJoinToGroup(
            target.spreadsheetId,
            devId,
            preferredName || getFriendlyDeviceLabel(''),
            guestEmail ?? undefined,
            {
              groupOwnerUid: loaded.snapshot.groupAccess?.ownerUid,
              snapshot: loaded.snapshot,
              accessToken: liveTok,
              attendanceFolderId: priorityFolderId,
              authUser: activeUser,
              forceRemoteWrite: Boolean(liveTok),
              status: 'pending',
            }
          );
          if (!retryJoin.attendanceError) {
            pendingApprovalAutoRetryCountRef.current = 0;
            setIsAutoSyncingPendingApproval(false);
            setPendingApprovalError(null);
          } else {
            const nextRetry = pendingApprovalAutoRetryCountRef.current;
            if (nextRetry < JOIN_AUTO_RETRY_DELAYS_MS.length) {
              pendingApprovalAutoRetryCountRef.current = nextRetry + 1;
              setIsAutoSyncingPendingApproval(true);
              setPendingApprovalError(null);
              if (pendingApprovalRetryTimerRef.current) {
                clearTimeout(pendingApprovalRetryTimerRef.current);
              }
              pendingApprovalRetryTimerRef.current = setTimeout(() => {
                void checkPendingApprovalStatus(false);
              }, JOIN_AUTO_RETRY_DELAYS_MS[nextRetry]);
            } else {
              setIsAutoSyncingPendingApproval(false);
              setPendingApprovalError(retryJoin.attendanceError);
            }
          }
          return;
        }
        pendingApprovalAutoRetryCountRef.current = 0;
        setIsAutoSyncingPendingApproval(false);
        if (manual) {
          setPendingApprovalError(
            'Aún pendiente: el director todavía no ha aceptado tu solicitud.'
          );
        }
      } catch (err) {
        const errStatus = err instanceof GoogleWorkspaceError ? err.status : 0;
        if (isGroupDeletedError(err)) {
          pendingApprovalAutoRetryCountRef.current = 0;
          setIsAutoSyncingPendingApproval(false);
          evictDeletedGroupForMember(
            target.spreadsheetId,
            'El director eliminó este grupo'
          );
          return;
        }
        if (!manual && pendingApprovalAutoRetryCountRef.current < JOIN_AUTO_RETRY_DELAYS_MS.length) {
          const nextRetry = pendingApprovalAutoRetryCountRef.current;
          pendingApprovalAutoRetryCountRef.current = nextRetry + 1;
          setIsAutoSyncingPendingApproval(true);
          setPendingApprovalError(null);
          if (pendingApprovalRetryTimerRef.current) {
            clearTimeout(pendingApprovalRetryTimerRef.current);
          }
          pendingApprovalRetryTimerRef.current = setTimeout(() => {
            void checkPendingApprovalStatus(false);
          }, JOIN_AUTO_RETRY_DELAYS_MS[nextRetry]);
          return;
        }
        setIsAutoSyncingPendingApproval(false);
        if (errStatus === 403) {
          setPendingApprovalError(
            'Permiso pendiente en Google Drive: aún se está verificando el acceso al archivo del grupo.'
          );
          return;
        }
        if (manual) {
          setPendingApprovalError(
            err instanceof Error && err.message
              ? err.message
              : 'No se pudo verificar el estado de tu solicitud.'
          );
        }
      } finally {
        if (manual) {
          setIsCheckingPendingApproval(false);
        }
      }
    },
    [
      evictDeletedGroupForMember,
      getFallbackStageForAuthState,
      getFreshDriveAccessToken,
      googleUser?.displayName,
      googleUser?.email,
      registerDeviceJoinToGroup,
    ]
  );

  useEffect(() => {
    if (isTabSuperseded || stage !== 'pending-approval' || !pendingApprovalGroup) {
      return;
    }
    const handleFocus = () => {
      void checkPendingApprovalStatus(false);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkPendingApprovalStatus(false);
      }
    };
    const handleOnlineReconnect = () => {
      void checkPendingApprovalStatus(false);
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnlineReconnect);
    if (isAutoSyncingPendingApproval && pendingApprovalAutoRetryCountRef.current === 0) {
      pendingApprovalAutoRetryCountRef.current = 1;
      pendingApprovalRetryTimerRef.current = setTimeout(() => {
        void checkPendingApprovalStatus(false);
      }, JOIN_AUTO_RETRY_DELAYS_MS[0]);
    }
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (isAutoSyncingPendingApproval) return;
      void checkPendingApprovalStatus(false);
    }, 5_000);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnlineReconnect);
      window.clearInterval(intervalId);
      if (pendingApprovalRetryTimerRef.current) {
        clearTimeout(pendingApprovalRetryTimerRef.current);
        pendingApprovalRetryTimerRef.current = null;
      }
    };
  }, [
    isTabSuperseded,
    stage,
    pendingApprovalGroup,
    isAutoSyncingPendingApproval,
    checkPendingApprovalStatus,
  ]);

  useEffect(() => {
    if (!shareModalOpen || !isOnline || !accessToken) return;
    if (
      session?.mode === 'create-group' &&
      !session.isDemo &&
      isLocalPendingGroupId(session.spreadsheetId)
    ) {
      void runAutoBackgroundSync(false);
    }
  }, [shareModalOpen, isOnline, accessToken, session?.mode, session?.isDemo, session?.spreadsheetId, runAutoBackgroundSync]);

  const handleReloadFromCloud = async () => {
    if (!session || session.isDemo) return;
    setIsSyncing(true);
    setHubError(null);
    setNeedsGoogleReconnect(false);
    setWorkspaceSyncNotice(null);
    try {
      await syncQueueRef.current.catch(() => {});

      const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;

      if (session.mode === 'join-group') {
        if (!session.spreadsheetId) return;
        if (isOfflineNow) {
          setWorkspaceSyncNotice({
            message:
              'Sin conexión a internet. Se muestran los datos guardados en este dispositivo.',
          });
          return;
        }
        haltedJoinedSyncSheetIdRef.current = null;
        setHaltedJoinedSyncSheetId(null);
        invalidateSpreadsheetCache(session.spreadsheetId);
        const loaded = await loadPublicGroupSpreadsheet(
          session.spreadsheetId,
          null,
          { forceRefresh: true, preferPublicFirst: true, clearErrorHalt: true }
        );
        const accessCheck = checkGroupMemberAccess(
          loaded.snapshot.groupAccess,
          activeUserEmail,
          deviceId
        );
        const serverJoin = accessCheck.allowed
          ? await registerDeviceJoinToGroup(
              session.spreadsheetId,
              deviceId,
              getCurrentAuthUser()?.displayName ||
                loadMemberDisplayName() ||
                boundAccount?.displayName ||
                'Integrante',
              activeUserEmail ?? undefined,
              {
                groupOwnerUid: loaded.snapshot.groupAccess?.ownerUid,
                snapshot: loaded.snapshot,
                accessToken: accessTokenRef.current,
                attendanceFolderId: loaded.snapshot.groupAccess?.attendanceFolderId,
              }
            )
          : { allowed: false, reason: accessCheck.reason };
        if (!accessCheck.allowed || !serverJoin.allowed) {
          const cached = loadGroupCache(session.spreadsheetId);
          if (cached) {
            saveGroupCache(session.spreadsheetId, { ...cached, lastAccessBlocked: true });
          }
          setJoinedGroups(removeJoinedGroup(session.spreadsheetId));
          const blockedMsg =
            serverJoin.reason ??
            accessCheck.reason ??
            'El administrador retiró la autorización de este dispositivo.';
          const fallback = getFallbackStageForAuthState();
          activeWorkspaceKeyRef.current = '';
          setShareModalOpen(false);
          setTrashSummaryModalOpen(false);
          setSession(null);
          setStage(fallback);
          if (fallback === 'hub') {
            setHubError(blockedMsg);
          } else if (fallback === 'activation') {
            setActivationNotice(blockedMsg);
          } else {
            setAuthError(blockedMsg);
          }
          return;
        }
        const resolvedTitle =
          cleanGroupTitle(loaded.title) && loaded.title !== 'Grupo Compartido - Atril'
            ? cleanGroupTitle(loaded.title)
            : session.workspaceName;
        const snapshotWithJoin: AtrilRepertoireSnapshot = serverJoin.entry
          ? {
              ...loaded.snapshot,
              groupAccess: upsertJoinedDeviceEntry(loaded.snapshot.groupAccess, serverJoin.entry),
            }
          : loaded.snapshot;
        const joinSyncIso = new Date().toISOString();
        applySnapshot(snapshotWithJoin, { lastSyncedAt: joinSyncIso });
        setJoinedDevices(snapshotWithJoin.groupAccess?.joinedDevices || []);
        setBlockedDevices(snapshotWithJoin.groupAccess?.blockedDevices || []);
        const nextMemberSession: WorkspaceSession = {
          ...session,
          workspaceName: resolvedTitle,
        };
        if (resolvedTitle !== session.workspaceName) {
          setSession(nextMemberSession);
        }
        persistSnapshotToCache(
          nextMemberSession,
          snapshotWithJoin,
          false,
          loaded.snapshot,
          joinSyncIso
        );
        if (serverJoin.attendanceError) {
          setWorkspaceSyncNotice({ message: serverJoin.attendanceError });
        }
        return;
      }

      if (isOfflineNow) {
        setWorkspaceSyncNotice({
          message:
            'Sin conexión a internet. Los cambios pendientes se subirán automáticamente al reconectar.',
        });
        return;
      }

      let token = await getFreshDriveAccessToken({
        emailHint: activeUserEmail,
        userInitiated: true,
      });
      if (!token) {
        // If Admin has an already-synced public group without pending uploads, still allow public refresh cleanly without popups
        if (
          session.mode === 'create-group' &&
          session.spreadsheetId &&
          !isLocalPendingGroupId(session.spreadsheetId) &&
          session.isPublicReadOnly &&
          !loadGroupCache(session.spreadsheetId)?.pendingSync
        ) {
          invalidateSpreadsheetCache(session.spreadsheetId);
          const loaded = await loadPublicGroupSpreadsheet(session.spreadsheetId, null, {
            forceRefresh: true,
            preferPublicFirst: true,
          });
          const publicSyncIso = new Date().toISOString();
          applySnapshot(loaded.snapshot, { lastSyncedAt: publicSyncIso });
          persistSnapshotToCache(session, loaded.snapshot, false, loaded.snapshot, publicSyncIso);
          return;
        }

        setNeedsGoogleReconnect(true);
        setWorkspaceSyncNotice({
          message: 'Para sincronizar con la nube, toca "Reconectar Drive".',
          needsReconnect: true,
        });
        return;
      }

      const executeCloudReload = async (activeToken: string) => {
        const liveAuthUser = getCurrentAuthUser();
        const { migratedMap } = await migratePendingLocalWorkspacesToDrive(
          activeToken,
          liveAuthUser,
          deviceId || 'DEV-LOCAL',
          {
            syncAllCachedGroups: false,
            syncPersonal: session.mode === 'personal',
          }
        );

        if (session.mode === 'personal') {
          const refreshedCache = loadPersonalCache();
          if (refreshedCache) {
            applySnapshot(refreshedCache.snapshot, {
              lastSyncedAt: getCacheLastSyncedAt(refreshedCache),
            });
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    spreadsheetId: refreshedCache.spreadsheetId ?? prev.spreadsheetId,
                    spreadsheetUrl: refreshedCache.spreadsheetUrl ?? prev.spreadsheetUrl,
                  }
                : prev
            );
          }
        } else if (session.mode === 'create-group' && session.spreadsheetId) {
          const promotedSheet = migratedMap.get(session.spreadsheetId);
          const activeId =
            promotedSheet?.id ??
            promotedGroupIdMapRef.current[session.spreadsheetId] ??
            session.spreadsheetId;
          if (!isLocalPendingGroupId(activeId)) {
            const loaded = await loadSpreadsheetSnapshot(activeToken, activeId, {
              forceRefresh: true,
            });
            const latestGroupCache = loadGroupCache(activeId);
            const { merged, needsCloudPush } = reconcileAtrilSnapshots({
              base: latestGroupCache?.syncedSnapshot,
              local: latestGroupCache?.snapshot ?? loaded.snapshot,
              cloud: loaded.snapshot,
              hasLocalPendingChanges: Boolean(latestGroupCache?.pendingSync),
            });
            if (needsCloudPush) {
              await saveSpreadsheetSnapshot(activeToken, activeId, merged);
            }
            let isPublic = Boolean(latestGroupCache?.isPublicReadOnly);
            if (!isPublic && !merged.groupAccess?.restrictedToMembers) {
              try {
                const activeAttId = (merged.groupAccess?.attendanceFolderId || '').trim();
                const activePermOk = activeAttId
                  ? await grantAnyoneWriterPermission(activeToken, activeAttId, { throwOnError: true })
                  : false;
                if (activePermOk) {
                  await enableGroupLinkSharing(activeToken, activeId);
                  isPublic = true;
                }
              } catch {
                // ignore if permissions unchanged
              }
            }
            const groupSyncIso = new Date().toISOString();
            const groupTitle = latestGroupCache?.title || session.workspaceName;
            saveGroupCache(activeId, {
              title: groupTitle,
              spreadsheetId: activeId,
              spreadsheetUrl:
                latestGroupCache?.spreadsheetUrl ??
                buildDriveFileViewUrl(activeId),
              isPublicReadOnly: isPublic,
              snapshot: merged,
              syncedSnapshot: merged,
              updatedAt: groupSyncIso,
              lastSyncedAt: groupSyncIso,
              pendingSync: false,
            });
          }
          const refreshedGroupCache = loadGroupCache(activeId);
          if (refreshedGroupCache) {
            applySnapshot(refreshedGroupCache.snapshot, {
              lastSyncedAt: getCacheLastSyncedAt(refreshedGroupCache),
            });
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    spreadsheetId: activeId,
                    spreadsheetUrl:
                      refreshedGroupCache.spreadsheetUrl ?? prev.spreadsheetUrl,
                    shareInviteUrl: isLocalPendingGroupId(activeId)
                      ? null
                      : buildGroupInviteUrl(activeId, refreshedGroupCache.title || prev.workspaceName),
                    isPublicReadOnly: Boolean(refreshedGroupCache.isPublicReadOnly),
                  }
                : prev
            );
          }
        }
      };

      try {
        await executeCloudReload(token);
      } catch (innerErr) {
        if (innerErr instanceof GoogleWorkspaceError && innerErr.status === 401) {
          invalidateAccessToken();
          setAccessToken(null);
          const refreshedTok = await getFreshDriveAccessToken({
            force: true,
            emailHint: activeUserEmail,
            userInitiated: true,
          });
          if (refreshedTok) {
            token = refreshedTok;
            await executeCloudReload(refreshedTok);
          } else {
            throw innerErr;
          }
        } else {
          throw innerErr;
        }
      }
    } catch (err) {
      const exactReason = err instanceof Error && err.message ? err.message : '';
      console.error('[ATRIL] Error al recargar desde la nube:', exactReason || err, {
        mode: session.mode,
        spreadsheetId: session.spreadsheetId,
        reason: exactReason,
        error: err,
      });
      const reloadErrStatus = err instanceof GoogleWorkspaceError ? err.status : 0;
      if (
        session.mode === 'join-group' &&
        session.spreadsheetId &&
        isGroupDeletedError(err)
      ) {
        haltedJoinedSyncSheetIdRef.current = session.spreadsheetId;
        setHaltedJoinedSyncSheetId(session.spreadsheetId);
        evictDeletedGroupForMember(session.spreadsheetId, 'El director eliminó este grupo');
        return;
      }
      if (session.mode === 'join-group' && reloadErrStatus === 403) {
        setWorkspaceSyncNotice({
          message:
            'Permiso pendiente en Google Drive: aún se está confirmando el acceso público al grupo.',
        });
        return;
      }
      if (
        session.mode === 'create-group' &&
        session.spreadsheetId &&
        (isGroupDeletedError(err) || reloadErrStatus === 404 || reloadErrStatus === 410)
      ) {
        evictDeletedOwnedGroup(
          session.spreadsheetId,
          'Este grupo ya no existe o fue enviado a la papelera de Google Drive.'
        );
        return;
      }
      if (err instanceof GoogleWorkspaceError && err.status === 401) {
        invalidateAccessToken();
        setAccessToken(null);
        setNeedsGoogleReconnect(true);
        setWorkspaceSyncNotice({
          message: 'Para sincronizar con Google Drive, toca "Reconectar Drive".',
          needsReconnect: true,
        });
        return;
      }
      const message =
        err instanceof Error ? err.message : 'No se pudo sincronizar con Google Drive.';
      setWorkspaceSyncNotice({
        message,
        needsReconnect: false,
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleHubSync = async () => {
    setHubError(null);
    setNeedsGoogleReconnect(false);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setHubError(
        'Sin conexión a internet. Tus cambios locales se subirán automáticamente al reconectar.'
      );
      return;
    }
    setIsLoadingWorkspace(true);
    try {
      await syncQueueRef.current.catch(() => {});
      let token = await getFreshDriveAccessToken({
        emailHint: activeUserEmail,
        userInitiated: true,
      });
      if (!token) {
        setNeedsGoogleReconnect(true);
        return;
      }
      const liveAuthUser = getCurrentAuthUser();
      try {
        await migratePendingLocalWorkspacesToDrive(
          token,
          liveAuthUser,
          deviceId || 'DEV-LOCAL',
          { syncAllCachedGroups: true }
        );
      } catch (syncErr) {
        if (syncErr instanceof GoogleWorkspaceError && syncErr.status === 401) {
          invalidateAccessToken();
          setAccessToken(null);
          const retriedTok = await getFreshDriveAccessToken({
            force: true,
            emailHint: activeUserEmail,
            userInitiated: true,
          });
          if (retriedTok) {
            token = retriedTok;
            await migratePendingLocalWorkspacesToDrive(
              retriedTok,
              liveAuthUser,
              deviceId || 'DEV-LOCAL',
              { syncAllCachedGroups: true }
            );
            return;
          }
        }
        throw syncErr;
      }
    } catch (err) {
      if (err instanceof GoogleWorkspaceError && err.status === 401) {
        invalidateAccessToken();
        setAccessToken(null);
        setNeedsGoogleReconnect(true);
        return;
      }
      setHubError(
        err instanceof Error ? err.message : 'No se pudo sincronizar con Google Drive.'
      );
    } finally {
      setIsLoadingWorkspace(false);
    }
  };

  const handleSaveSong = async (draft: {
    id?: string;
    titulo: string;
    tonoOriginal: string;
    modalidad: string;
    genero: string;
    ritmo: string;
    letraConAcordes: string;
  }): Promise<Song | null> => {
    if (!session?.isAdmin) return null;

    const { nextId, nextOrden } = getNextSongCorrelativeMeta(songs);
    const finalId = draft.id || nextId;

    const existing = songs.find((s) => String(s.id) === String(finalId));
    const songObj: Song = {
      id: finalId,
      orden: existing ? existing.orden : nextOrden,
      titulo: draft.titulo,
      tonoOriginal: draft.tonoOriginal,
      modalidad: draft.modalidad,
      genero: draft.genero,
      ritmo: draft.ritmo,
      letraConAcordes: draft.letraConAcordes,
      tonosCantantes: existing ? { ...existing.tonosCantantes } : {},
    };

    const nextSongs = sortSongsCorrelative(
      existing
        ? songs.map((s) => (String(s.id) === String(finalId) ? songObj : s))
        : [...songs, songObj]
    );

    // Silent background save (offline cache + cloud queue)
    setSongs(nextSongs);
    queueBackgroundSync({
      songs: nextSongs,
      repertorios,
      ritmosOrder,
      groupAccess,
      trash,
    });

    return songObj;
  };

  const handleDeleteSong = (song: Song) => {
    if (!session?.isAdmin) return;
    const nextSongs = songs.filter((s) => String(s.id) !== String(song.id));
    setConfirmDialog({
      isOpen: true,
      title: `Eliminar "${song.titulo}"`,
      message:
        accessToken && session.spreadsheetId && !session.isDemo
          ? `Se moverá "${song.titulo}" a Papelera y se actualizará tu archivo en Google Drive.`
          : `¿Estás seguro que deseas mover "${song.titulo}" a Papelera?`,
      confirmLabel: 'Sí, Eliminar',
      tone: 'danger',
      onConfirm: () => {
        const deletedEntry: AtrilDeletedSongBackup = {
          ...song,
          deletedAt: new Date().toISOString(),
        };
        const nextTrash = [deletedEntry, ...trash];
        setSongs(nextSongs);
        setTrash(nextTrash);
        const nextSnap: AtrilRepertoireSnapshot = {
          songs: nextSongs,
          repertorios,
          ritmosOrder,
          groupAccess,
          trash: nextTrash,
        };
        queueBackgroundSync(nextSnap);
        setConfirmDialog((d) => ({ ...d, isOpen: false }));
      },
    });
  };

  const handleRestoreTrashSong = (item: AtrilDeletedSongBackup) => {
    if (!session?.isAdmin) return;
    const { deletedAt: _deletedAt, ...songFields } = item;
    const { nextId, nextOrden } = getNextSongCorrelativeMeta(songs);
    const idExists = songs.some((s) => String(s.id) === String(songFields.id));
    const ordenExists = songs.some((s) => Number(s.orden) === Number(songFields.orden));
    const restoredSong: Song = {
      ...songFields,
      id: idExists ? nextId : songFields.id,
      orden: idExists || ordenExists ? nextOrden : songFields.orden,
      tonosCantantes: { ...(songFields.tonosCantantes || {}) },
    };
    const nextSongs = sortSongsCorrelative([...songs, restoredSong]);
    let removedOnce = false;
    const nextTrash = trash.filter((t) => {
      if (
        !removedOnce &&
        String(t.id) === String(item.id) &&
        (t.deletedAt || '') === (item.deletedAt || '') &&
        t.titulo === item.titulo
      ) {
        removedOnce = true;
        return false;
      }
      return true;
    });
    setSongs(nextSongs);
    setTrash(nextTrash);
    queueBackgroundSync({
      songs: nextSongs,
      repertorios,
      ritmosOrder,
      groupAccess,
      trash: nextTrash,
    });
  };

  const handlePermanentDeleteTrashSong = (item: AtrilDeletedSongBackup) => {
    if (!session?.isAdmin) return;
    let removedOnce = false;
    const nextTrash = trash.filter((t) => {
      if (
        !removedOnce &&
        String(t.id) === String(item.id) &&
        (t.deletedAt || '') === (item.deletedAt || '') &&
        t.titulo === item.titulo
      ) {
        removedOnce = true;
        return false;
      }
      return true;
    });
    setTrash(nextTrash);
    queueBackgroundSync({
      songs,
      repertorios,
      ritmosOrder,
      groupAccess,
      trash: nextTrash,
    });
  };

  const handleUpdateSingerKey = (songId: string, singerName: string, tono: string | null) => {
    if (!session?.isAdmin) return;
    const nextSongs = songs.map((s) => {
      if (String(s.id) !== String(songId)) return s;
      const nextTonos = { ...(s.tonosCantantes || {}) };
      if (tono === null) {
        delete nextTonos[singerName.toUpperCase()];
      } else {
        nextTonos[singerName.toUpperCase()] = tono.toUpperCase();
      }
      return { ...s, tonosCantantes: nextTonos };
    });

    setSongs(nextSongs);
    queueBackgroundSync({
      songs: nextSongs,
      repertorios,
      ritmosOrder,
      groupAccess,
      trash,
    });
  };

  const handleSaveRepertorios = (nextReps: RepertoriosMap) => {
    if (!session?.isAdmin) return;
    setRepertorios(nextReps);
    queueBackgroundSync({
      songs,
      repertorios: nextReps,
      ritmosOrder,
      groupAccess,
      trash,
    });
  };

  const handleDeleteRepertorio = (repId: string, onDeleted?: () => void) => {
    if (!session?.isAdmin) return;
    const keys = Object.keys(repertorios);
    if (keys.length === 0) return;
    const target = repertorios[repId];
    if (!target) return;

    setConfirmDialog({
      isOpen: true,
      title: `Eliminar repertorio "${target.nombre}"`,
      message: `¿Estás seguro que deseas eliminar el repertorio "${target.nombre}"? Las canciones seguirán guardadas en tu cancionero.`,
      confirmLabel: 'Sí, Eliminar',
      tone: 'danger',
      onConfirm: () => {
        const nextReps: RepertoriosMap = { ...repertorios };
        delete nextReps[repId];
        setRepertorios(nextReps);
        queueBackgroundSync({
          songs,
          repertorios: nextReps,
          ritmosOrder,
          groupAccess,
          trash,
        });
        setConfirmDialog((d) => ({ ...d, isOpen: false }));
        onDeleted?.();
      },
    });
  };

  const handleSaveSongsOrder = (nextSongs: Song[]) => {
    if (!session?.isAdmin) return;
    setSongs(nextSongs);
    queueBackgroundSync({
      songs: nextSongs,
      repertorios,
      ritmosOrder,
      groupAccess,
      trash,
    });
  };

  const handleSaveRitmosOrder = (nextOrder: string[]) => {
    if (!session?.isAdmin) return;
    setRitmosOrder(nextOrder);
    queueBackgroundSync({
      songs,
      repertorios,
      ritmosOrder: nextOrder,
      groupAccess,
      trash,
    });
  };

  const handleDeleteContextSinger = (singerName: string, onDeleted?: () => void) => {
    if (!session?.isAdmin) return;
    const cleanSinger = singerName.trim().toUpperCase();
    if (!cleanSinger) return;

    const targetSession = session;
    const contextLabel =
      targetSession.mode === 'personal'
        ? 'Mi Repertorio'
        : formatGroupDisplayName(targetSession.workspaceName) || 'ESTE GRUPO';

    setConfirmDialog({
      isOpen: true,
      title: `Eliminar cantante "${cleanSinger}"`,
      message: `Se eliminará a "${cleanSinger}" y sus tonos únicamente de "${contextLabel}". Los demás cantantes y los otros repertorios o grupos no se verán afectados.`,
      confirmLabel: 'Sí, Eliminar',
      tone: 'danger',
      onConfirm: () => {
        const { songs: updatedSongs, repertorios: updatedReps } =
          removeSingerFromWorkspaceSnapshot({
            songs,
            repertorios,
            singerName: cleanSinger,
          });
        removeSingerFromWorkspaceLocalStorage(targetSession, cleanSinger);
        setSongs(updatedSongs);
        setRepertorios(updatedReps);
        const nextSnap: AtrilRepertoireSnapshot = {
          songs: updatedSongs,
          repertorios: updatedReps,
          ritmosOrder,
          groupAccess,
          trash,
        };
        persistSnapshotToCache(
          targetSession,
          nextSnap,
          !targetSession.isDemo &&
            (!isOnline ||
              !accessToken ||
              (targetSession.mode === 'create-group' &&
                isLocalPendingGroupId(targetSession.spreadsheetId)))
        );
        queueBackgroundSync(nextSnap);
        onDeleted?.();
        setConfirmDialog((d) => ({ ...d, isOpen: false }));
      },
    });
  };

  const handleLoadSourceSongs = useCallback(
    async (sourceGroupId?: string): Promise<Song[]> => {
      if (session?.mode === 'personal') {
        if (!sourceGroupId) {
          throw new Error('Selecciona un grupo para copiar canciones.');
        }
        if (session.isDemo && !accessToken) {
          return demoSnapshotsRef.current[`group:${sourceGroupId}`]?.songs ?? [...SEED_SONGS];
        }
        if (accessToken && !isLocalPendingGroupId(sourceGroupId)) {
          const loaded = await loadSpreadsheetSnapshot(accessToken, sourceGroupId);
          return loaded.snapshot.songs;
        }
        const cachedGroup = loadGroupCache(sourceGroupId);
        if (cachedGroup) return cachedGroup.snapshot.songs;
        throw new Error('Sincroniza con Google Drive para leer canciones de este grupo.');
      }

      if (session?.isDemo && !accessToken) {
        return demoSnapshotsRef.current.personal?.songs ?? [...SEED_SONGS];
      }
      if (accessToken) {
        const { sheet } = await findOrCreatePersonalSpreadsheet(accessToken);
        const loaded = await loadSpreadsheetSnapshot(accessToken, sheet.id);
        return loaded.snapshot.songs;
      }
      const cachedPersonal = loadPersonalCache();
      if (cachedPersonal) return cachedPersonal.snapshot.songs;
      throw new Error('Sincroniza tu cuenta de Google para acceder a Mi Repertorio.');
    },
    [accessToken, session?.isDemo, session?.mode]
  );

  const handleImportSongsFromModal = (chosenSongs: Song[]) => {
    if (!session?.isAdmin || chosenSongs.length === 0) return;
    const { nextId, nextOrden } = getNextSongCorrelativeMeta(songs);
    const startId = parseInt(nextId, 10) || 1;
    const imported: Song[] = chosenSongs.map((s, idx) => ({
      ...s,
      id: String(startId + idx),
      orden: nextOrden + idx,
      tonosCantantes: { ...(s.tonosCantantes || {}) },
    }));
    const nextSongs = sortSongsCorrelative([...songs, ...imported]);
    setSongs(nextSongs);
    queueBackgroundSync({
      songs: nextSongs,
      repertorios,
      ritmosOrder,
      groupAccess,
      trash,
    });
  };

  const handleRefreshAccessLists = useCallback(
    async (forceRefresh = false, manualTrigger = false) => {
      if (!session?.spreadsheetId) return;
      const targetId = session.spreadsheetId;

      const existingInFlight = inFlightAccessRefreshRef.current.get(targetId);
      if (existingInFlight) {
        await existingInFlight;
        if (!forceRefresh) return;
      }

      const refreshTask = (async () => {
        const startMutationVersion = accessMutationVersionRef.current;
        const currentAccess =
          groupAccessGroupIdRef.current === targetId
            ? currentSnapshotRef.current.groupAccess ?? DEFAULT_GROUP_ACCESS
            : DEFAULT_GROUP_ACCESS;
        try {
          if (session.isDemo) {
            const demoSnap = demoSnapshotsRef.current[`group:${targetId}`];
            const demoAccess = demoSnap?.groupAccess ?? currentAccess;
            const mergedBlocked = demoAccess.blockedDevices || [];
            const mergedJoined = excludeOwnerEntriesFromJoinedDevices(
              mergeJoinedDeviceLists(
                [demoAccess.joinedDevices, currentAccess.joinedDevices],
                mergedBlocked,
                demoAccess.blockedEmails
              ),
              {
                ownerEmail: demoAccess.ownerEmail || activeUserEmail,
                ownerDeviceId: deviceIdRef.current,
              }
            );
            setJoinedDevices((prev) =>
              JSON.stringify(prev) === JSON.stringify(mergedJoined) ? prev : mergedJoined
            );
            setBlockedDevices((prev) =>
              JSON.stringify(prev) === JSON.stringify(mergedBlocked) ? prev : mergedBlocked
            );
            setGroupAccess((prev) => {
              const next: GroupAccessConfig = {
                ...prev,
                ...demoAccess,
                joinedDevices: mergedJoined,
                approvedDevices: demoAccess.approvedDevices ?? prev.approvedDevices ?? [],
                blockedDevices: mergedBlocked,
              };
              return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
            });
            return;
          }

          if (isTabSupersededRef.current) return;
          const cached = loadGroupCache(targetId);
          let tok = await getFreshDriveAccessToken({
            emailHint: activeUserEmail,
            userInitiated: Boolean(manualTrigger),
            verifyLive: Boolean(manualTrigger),
            allowInteractiveFallback: Boolean(manualTrigger),
          });
          const authUid = getCurrentAuthUser()?.uid;
          const cleanActiveEmail = (activeUserEmail || getCurrentAuthUser()?.email || '')
            .trim()
            .toLowerCase();

          let cloudAccess: GroupAccessConfig | undefined;
          let driveFolderJoins: GroupDeviceEntry[] = [];

          const mappedTargetId = promotedGroupIdMapRef.current[targetId];
          const resolvedGroupDriveId =
            mappedTargetId && !isLocalPendingGroupId(mappedTargetId)
              ? mappedTargetId
              : targetId;

          let resolvedAttendanceFolderId =
            cached?.snapshot.groupAccess?.attendanceFolderId?.trim() ||
            currentAccess.attendanceFolderId?.trim() ||
            '';

          let refreshAccessError: string | null = null;

          if (!isLocalPendingGroupId(resolvedGroupDriveId) && isOnline && tok) {
            if (!getSheetsRateLimitState().isCoolingDown && forceRefresh) {
              try {
                const loadedCloud = await loadSpreadsheetSnapshot(tok, resolvedGroupDriveId, {
                  forceRefresh: true,
                });
                cloudAccess = loadedCloud.snapshot.groupAccess;
              } catch (err) {
                if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 403)) {
                  invalidateAccessToken();
                  accessTokenRef.current = null;
                  setAccessToken(null);
                  const refreshed = await getFreshDriveAccessToken({
                    force: true,
                    emailHint: activeUserEmail,
                    userInitiated: Boolean(forceRefresh || manualTrigger),
                    allowInteractiveFallback: Boolean(manualTrigger),
                  });
                  if (refreshed) {
                    tok = refreshed;
                    const loadedCloud = await loadSpreadsheetSnapshot(tok, resolvedGroupDriveId, {
                      forceRefresh: true,
                    }).catch(() => null);
                    cloudAccess = loadedCloud?.snapshot.groupAccess;
                  }
                }
              }
            }

            resolvedAttendanceFolderId =
              cloudAccess?.attendanceFolderId?.trim() || resolvedAttendanceFolderId;

            if (!resolvedAttendanceFolderId && tok) {
              try {
                const ensuredFolderId = await ensureGroupAttendanceFolder(
                  tok,
                  session.workspaceName || cached?.title || 'GRUPO',
                  null,
                  { requirePublicPermission: true }
                );
                if (ensuredFolderId) {
                  resolvedAttendanceFolderId = ensuredFolderId;
                  const snapWithFolder: AtrilRepertoireSnapshot = {
                    ...currentSnapshotRef.current,
                    groupAccess: {
                      ...(cloudAccess ?? cached?.snapshot.groupAccess ?? currentAccess),
                      attendanceFolderId: ensuredFolderId,
                    },
                  };
                  await saveSpreadsheetSnapshot(tok, resolvedGroupDriveId, snapWithFolder).catch(() => {});
                }
              } catch (folderErr) {
                const fStatus =
                  folderErr instanceof GoogleWorkspaceError ? folderErr.status : undefined;
                const fMsg =
                  folderErr instanceof Error ? folderErr.message : String(folderErr);
                console.error('[ATRIL Asistencia Drive] Error asegurando carpeta de asistencia:', {
                  groupSheetId: resolvedGroupDriveId,
                  status: fStatus,
                  error: fMsg,
                });
                refreshAccessError = `No se pudo preparar la carpeta de asistencia${fStatus ? ` (HTTP ${fStatus})` : ''}: ${fMsg}`;
              }
            }

          }

          const isAttendanceCoolingDown =
            !manualTrigger &&
            resolvedAttendanceFolderId &&
            Date.now() < (attendanceReadCooldownUntilRef.current[resolvedAttendanceFolderId] || 0);

          if (
            !isLocalPendingGroupId(resolvedGroupDriveId) &&
            isOnline &&
            resolvedAttendanceFolderId &&
            !isAttendanceCoolingDown
          ) {
            try {
              driveFolderJoins = await listGroupAttendanceFolderEntries(
                null,
                resolvedAttendanceFolderId
              );
              delete attendanceReadCooldownUntilRef.current[resolvedAttendanceFolderId];
              for (const k of Array.from(attendanceReadWarnedRef.current)) {
                if (k.startsWith(`${resolvedAttendanceFolderId}:`)) {
                  attendanceReadWarnedRef.current.delete(k);
                }
              }
            } catch (err) {
              const errStatus = err instanceof GoogleWorkspaceError ? err.status : undefined;
              const errMsg = err instanceof Error ? err.message : String(err);
              const isTransientOrForbidden =
                errStatus === 403 ||
                errStatus === 502 ||
                errStatus === 503 ||
                errStatus === 0 ||
                errStatus === undefined;
              if (isTransientOrForbidden) {
                attendanceReadCooldownUntilRef.current[resolvedAttendanceFolderId] =
                  Date.now() + 60_000;
                const warnKey = `${resolvedAttendanceFolderId}:${errStatus ?? 'net'}`;
                if (!attendanceReadWarnedRef.current.has(warnKey)) {
                  attendanceReadWarnedRef.current.add(warnKey);
                  console.warn(
                    `[ATRIL Asistencia Drive] Lectura de carpeta pausada temporalmente (${errStatus ?? 'CORS/red'}): ${resolvedAttendanceFolderId}`
                  );
                }
                if (manualTrigger) {
                  refreshAccessError = `No se pudo leer la carpeta de asistencia${errStatus ? ` (HTTP ${errStatus})` : ''}: ${errMsg}`;
                }
              } else {
                console.warn(
                  `[ATRIL Asistencia Drive] Error leyendo carpeta de asistencia (${errStatus}): ${resolvedAttendanceFolderId}`
                );
                refreshAccessError = `No se pudo leer la carpeta de asistencia${errStatus ? ` (HTTP ${errStatus})` : ''}: ${errMsg}`;
              }
            }
          }

          if (!isTabSupersededRef.current) {
            setShareAccessError(refreshAccessError);
          }

          const baseBlocked = [
            ...(cloudAccess?.blockedDevices ??
              cached?.snapshot.groupAccess?.blockedDevices ??
              currentAccess.blockedDevices ??
              []),
          ];
          const mergedBlockedMap = new Map<string, GroupDeviceEntry>();
          for (const b of baseBlocked) {
            const id = b.deviceId.trim().toUpperCase();
            if (id) {
              mergedBlockedMap.set(id, { ...b, deviceId: id });
            }
          }
          const mergedBlocked = Array.from(mergedBlockedMap.values());
          const mergedBlockedEmails =
            cloudAccess?.blockedEmails ??
            cached?.snapshot.groupAccess?.blockedEmails ??
            currentAccess.blockedEmails ??
            [];

          const resolvedOwnerUid =
            cloudAccess?.ownerUid ??
            cached?.snapshot.groupAccess?.ownerUid ??
            currentAccess.ownerUid ??
            authUid;
          const resolvedOwnerEmail =
            cloudAccess?.ownerEmail ??
            cached?.snapshot.groupAccess?.ownerEmail ??
            currentAccess.ownerEmail ??
            (cleanActiveEmail || undefined);

          const mergedJoined = excludeOwnerEntriesFromJoinedDevices(
            mergeJoinedDeviceLists(
              [
                driveFolderJoins,
                cloudAccess?.joinedDevices,
                cached?.snapshot.groupAccess?.joinedDevices,
                currentAccess.joinedDevices,
              ],
              mergedBlocked,
              mergedBlockedEmails
            ),
            {
              ownerEmail: resolvedOwnerEmail,
              ownerDeviceId: deviceIdRef.current,
            }
          );

          const resolvedApproved =
            cloudAccess?.approvedDevices ??
            cached?.snapshot.groupAccess?.approvedDevices ??
            currentAccess.approvedDevices ??
            [];
          const resolvedRejected =
            cloudAccess?.rejectedDevices ??
            cached?.snapshot.groupAccess?.rejectedDevices ??
            currentAccess.rejectedDevices ??
            [];

          const nextAccess: GroupAccessConfig = {
            ...currentAccess,
            ...(cached?.snapshot.groupAccess ?? {}),
            ...(cloudAccess ?? {}),
            ...(resolvedAttendanceFolderId
              ? { attendanceFolderId: resolvedAttendanceFolderId }
              : {}),
            ...(resolvedOwnerUid ? { ownerUid: resolvedOwnerUid } : {}),
            ...(resolvedOwnerEmail ? { ownerEmail: resolvedOwnerEmail } : {}),
            approvedDevices: resolvedApproved,
            rejectedDevices: resolvedRejected,
            joinedDevices: mergedJoined,
            blockedDevices: mergedBlocked,
            blockedEmails: mergedBlockedEmails,
          };

          if (
            isTabSupersededRef.current ||
            accessMutationVersionRef.current !== startMutationVersion
          ) {
            return;
          }

          groupAccessGroupIdRef.current = targetId;
          setJoinedDevices((prev) =>
            JSON.stringify(prev) === JSON.stringify(mergedJoined) ? prev : mergedJoined
          );
          setBlockedDevices((prev) =>
            JSON.stringify(prev) === JSON.stringify(mergedBlocked) ? prev : mergedBlocked
          );
          setGroupAccess((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextAccess) ? prev : nextAccess
          );

          if (cached) {
            saveGroupCache(targetId, {
              ...cached,
              snapshot: {
                ...cached.snapshot,
                groupAccess: nextAccess,
              },
              updatedAt: new Date().toISOString(),
            });
          }
        } catch (err) {
          if (!isTabSupersededRef.current && manualTrigger) {
            setShareAccessError(
              err instanceof Error && err.message
                ? err.message
                : 'No se pudo actualizar la lista de integrantes desde Google Drive.'
            );
          }
        }
      })();

      inFlightAccessRefreshRef.current.set(targetId, refreshTask);
      try {
        await refreshTask;
      } finally {
        if (inFlightAccessRefreshRef.current.get(targetId) === refreshTask) {
          inFlightAccessRefreshRef.current.delete(targetId);
        }
      }
    },
    [session?.spreadsheetId, session?.workspaceName, session?.mode, session?.isAdmin, session?.isDemo, accessToken, activeUserEmail, isOnline]
  );

  const handleEnablePublicSharing = async () => {
    if (!session?.spreadsheetId) return;
    setIsEnablingShare(true);
    setShareAccessError(null);
    try {
      const authUid = getCurrentAuthUser()?.uid;
      let nextAccess: GroupAccessConfig = {
        ...groupAccess,
        ...(authUid ? { ownerUid: groupAccess.ownerUid || authUid } : {}),
        restrictedToMembers: false,
      };
      const tok = await getFreshDriveAccessToken({
        emailHint: activeUserEmail,
        userInitiated: true,
        verifyLive: true,
        allowInteractiveFallback: true,
      });
      if (tok && !session.isDemo && !isLocalPendingGroupId(session.spreadsheetId)) {
        const ensuredFolderId = await ensureGroupAttendanceFolder(
          tok,
          session.workspaceName,
          groupAccess.attendanceFolderId,
          { requirePublicPermission: true }
        );
        if (!ensuredFolderId) {
          throw new Error(
            'No se pudo crear ni confirmar el permiso público de escritura en la carpeta de asistencia.'
          );
        }
        nextAccess = {
          ...nextAccess,
          attendanceFolderId: ensuredFolderId,
        };
        await enableGroupLinkSharing(tok, session.spreadsheetId);
        const nextSnap: AtrilRepertoireSnapshot = {
          songs,
          repertorios,
          ritmosOrder,
          groupAccess: nextAccess,
          trash,
        };
        await syncSnapshotToCloud(sessionRef.current || session, nextSnap, undefined, {
          userInitiated: true,
          verifyTokenBeforeWrite: false,
        });
        setSession((prev) => (prev ? { ...prev, isPublicReadOnly: true } : prev));
      }
      setGroupAccess(nextAccess);
    } catch (err) {
      const errStatus = err instanceof GoogleWorkspaceError ? err.status : undefined;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error('[ATRIL Asistencia Drive] Error habilitando enlace público del grupo:', {
        spreadsheetId: session.spreadsheetId,
        attendanceFolderId: groupAccess.attendanceFolderId,
        status: errStatus,
        error: errMsg,
      });
      setShareAccessError(
        `No se habilitó el enlace público${errStatus ? ` (HTTP ${errStatus})` : ''}: ${errMsg}`
      );
    } finally {
      setIsEnablingShare(false);
    }
  };

  const handleApproveGroupDevice = async (device: GroupDeviceEntry) => {
    if (!session?.spreadsheetId) return;
    const cleanId = device.deviceId.trim().toUpperCase();
    if (!cleanId) return;
    accessMutationVersionRef.current += 1;
    const nowIso = new Date().toISOString();
    const cleanEmail = (device.email || '').trim().toLowerCase();
    const approvedEntry: GroupDeviceEntry = {
      ...device,
      deviceId: cleanId,
      ...(cleanEmail ? { email: cleanEmail } : {}),
      status: 'approved',
      joinedAt: device.joinedAt || nowIso,
      lastSeenAt: nowIso,
    };

    const nextBlocked = blockedDevices.filter(
      (d) => d.deviceId.trim().toUpperCase() !== cleanId
    );
    const nextBlockedEmails = (groupAccess.blockedEmails || []).filter(
      (e) => !cleanEmail || e.trim().toLowerCase() !== cleanEmail
    );
    const nextApproved = [
      approvedEntry,
      ...(groupAccess.approvedDevices || []).filter(
        (d) => d.deviceId.trim().toUpperCase() !== cleanId
      ),
    ];
    const nextRejected = (groupAccess.rejectedDevices || []).filter(
      (d) => d.deviceId.trim().toUpperCase() !== cleanId
    );
    const nextJoined = mergeJoinedDeviceLists(
      [joinedDevices, [approvedEntry]],
      nextBlocked,
      nextBlockedEmails
    );

    setJoinedDevices(nextJoined);
    setBlockedDevices(nextBlocked);

    const nextAccess: GroupAccessConfig = {
      ...groupAccess,
      joinedDevices: nextJoined,
      approvedDevices: nextApproved,
      rejectedDevices: nextRejected,
      blockedDevices: nextBlocked,
      blockedEmails: nextBlockedEmails,
    };
    setGroupAccess(nextAccess);
    const nextSnap: AtrilRepertoireSnapshot = {
      songs,
      repertorios,
      ritmosOrder,
      groupAccess: nextAccess,
      trash,
    };
    currentSnapshotRef.current = nextSnap;
    persistSnapshotToCache(session, nextSnap, true);
    await syncSnapshotToCloud(session, nextSnap, undefined, {
      userInitiated: true,
      verifyTokenBeforeWrite: true,
      allowInteractiveFallback: true,
    });
  };

  const handleRejectGroupDevice = async (device: GroupDeviceEntry) => {
    if (!session?.spreadsheetId) return;
    const cleanId = device.deviceId.trim().toUpperCase();
    if (!cleanId) return;
    accessMutationVersionRef.current += 1;
    const nowIso = new Date().toISOString();
    const rejectedEntry: GroupDeviceEntry = {
      ...device,
      deviceId: cleanId,
      status: 'pending',
      lastSeenAt: nowIso,
    };
    const nextJoined = joinedDevices.filter(
      (d) => d.deviceId.trim().toUpperCase() !== cleanId
    );
    const nextApproved = (groupAccess.approvedDevices || []).filter(
      (d) => d.deviceId.trim().toUpperCase() !== cleanId
    );
    const nextRejected = [
      rejectedEntry,
      ...(groupAccess.rejectedDevices || []).filter(
        (d) => d.deviceId.trim().toUpperCase() !== cleanId
      ),
    ];
    setJoinedDevices(nextJoined);

    const nextAccess: GroupAccessConfig = {
      ...groupAccess,
      joinedDevices: nextJoined,
      approvedDevices: nextApproved,
      rejectedDevices: nextRejected,
    };
    setGroupAccess(nextAccess);
    const nextSnap: AtrilRepertoireSnapshot = {
      songs,
      repertorios,
      ritmosOrder,
      groupAccess: nextAccess,
      trash,
    };
    currentSnapshotRef.current = nextSnap;
    persistSnapshotToCache(session, nextSnap, true);
    await syncSnapshotToCloud(session, nextSnap, undefined, {
      userInitiated: true,
      verifyTokenBeforeWrite: true,
      allowInteractiveFallback: true,
    });
  };

  const handleBlockGroupDevice = async (device: GroupDeviceEntry) => {
    if (!session?.spreadsheetId) return;
    const cleanId = device.deviceId.trim().toUpperCase();
    if (!cleanId) return;
    const ownDevId = (deviceIdRef.current || '').trim().toUpperCase();
    if (ownDevId && cleanId === ownDevId) {
      throw new Error('No puedes vetar tu propio dispositivo administrador.');
    }
    accessMutationVersionRef.current += 1;
    const nowIso = new Date().toISOString();
    const cleanDeviceEmail = (device.email || '').trim().toLowerCase();
    const blockedEntry: GroupDeviceEntry = {
      ...device,
      deviceId: cleanId,
      lastSeenAt: nowIso,
    };
    const nextJoined = joinedDevices.filter(
      (d) => d.deviceId.trim().toUpperCase() !== cleanId
    );
    const nextApproved = (groupAccess.approvedDevices || []).filter((d) => {
      const idMatch = d.deviceId.trim().toUpperCase() === cleanId;
      const emailMatch =
        cleanDeviceEmail && (d.email || '').trim().toLowerCase() === cleanDeviceEmail;
      return !idMatch && !emailMatch;
    });
    const nextRejected = (groupAccess.rejectedDevices || []).filter(
      (d) => d.deviceId.trim().toUpperCase() !== cleanId
    );
    const nextBlocked = [
      blockedEntry,
      ...blockedDevices.filter((d) => d.deviceId.trim().toUpperCase() !== cleanId),
    ];
    const emailSet = new Set(
      [...(groupAccess.blockedEmails || []), ...(device.email ? [device.email] : [])]
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    );
    setJoinedDevices(nextJoined);
    setBlockedDevices(nextBlocked);

    const nextAccess: GroupAccessConfig = {
      ...groupAccess,
      joinedDevices: nextJoined,
      approvedDevices: nextApproved,
      rejectedDevices: nextRejected,
      blockedDevices: nextBlocked,
      blockedEmails: Array.from(emailSet),
    };
    setGroupAccess(nextAccess);
    const nextSnap: AtrilRepertoireSnapshot = {
      songs,
      repertorios,
      ritmosOrder,
      groupAccess: nextAccess,
      trash,
    };
    currentSnapshotRef.current = nextSnap;
    persistSnapshotToCache(session, nextSnap, true);
    await syncSnapshotToCloud(session, nextSnap, undefined, {
      userInitiated: true,
      verifyTokenBeforeWrite: true,
      allowInteractiveFallback: true,
    });
  };

  const handleUnblockGroupDevice = async (device: GroupDeviceEntry) => {
    if (!session?.spreadsheetId) return;
    accessMutationVersionRef.current += 1;
    const nextBlocked = blockedDevices.filter(
      (d) => d.deviceId.toUpperCase() !== device.deviceId.toUpperCase()
    );
    const removedEmail = (device.email || '').trim().toLowerCase();
    const nextBlockedEmails = (groupAccess.blockedEmails || []).filter(
      (e) => e.trim().toLowerCase() !== removedEmail
    );
    setBlockedDevices(nextBlocked);

    const nextAccess: GroupAccessConfig = {
      ...groupAccess,
      joinedDevices,
      approvedDevices: groupAccess.approvedDevices || [],
      blockedDevices: nextBlocked,
      blockedEmails: nextBlockedEmails,
    };
    setGroupAccess(nextAccess);
    const nextSnap: AtrilRepertoireSnapshot = {
      songs,
      repertorios,
      ritmosOrder,
      groupAccess: nextAccess,
      trash,
    };
    currentSnapshotRef.current = nextSnap;
    persistSnapshotToCache(session, nextSnap, true);
    await syncSnapshotToCloud(session, nextSnap, undefined, {
      userInitiated: true,
      verifyTokenBeforeWrite: true,
      allowInteractiveFallback: true,
    });
  };

  const handleDeleteCurrentGroup = () => {
    const activeSession = sessionRef.current || session;
    if (!activeSession || activeSession.mode !== 'create-group' || !activeSession.isAdmin) {
      return;
    }
    const rawTargetId = activeSession.spreadsheetId;
    if (!rawTargetId) return;
    const mappedDriveId = promotedGroupIdMapRef.current[rawTargetId];
    const targetId =
      mappedDriveId && !isLocalPendingGroupId(mappedDriveId) ? mappedDriveId : rawTargetId;
    const cleanName = cleanGroupTitle(activeSession.workspaceName) || 'GRUPO';
    const isDriveGroup = !activeSession.isDemo && !isLocalPendingGroupId(targetId);

    setConfirmDialog({
      isOpen: true,
      title: `Eliminar grupo "${cleanName}"`,
      message: isDriveGroup
        ? `¿Estás seguro que deseas eliminar el grupo "${cleanName}"? Desaparecerá al instante y se enviará a la papelera de Google Drive en segundo plano.`
        : `¿Estás seguro que deseas eliminar el grupo "${cleanName}"? Se borrará de este dispositivo y de Tus grupos creados.`,
      confirmLabel: 'Sí, Eliminar grupo',
      tone: 'danger',
      onConfirm: () => {
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        const pendingId = latestPendingSnapshotRef.current?.session.spreadsheetId;
        if (pendingId === rawTargetId || pendingId === targetId) {
          latestPendingSnapshotRef.current = null;
        }

        deletedGroupIdsRef.current.add(rawTargetId);
        deletedGroupIdsRef.current.add(targetId);
        for (const [k, v] of Object.entries(promotedGroupIdMapRef.current)) {
          if (k === rawTargetId || k === targetId || v === rawTargetId || v === targetId) {
            deletedGroupIdsRef.current.add(k);
            deletedGroupIdsRef.current.add(v);
            delete promotedGroupIdMapRef.current[k];
          }
        }

        const folderIdToTrash =
          groupAccess.attendanceFolderId ||
          currentSnapshotRef.current.groupAccess?.attendanceFolderId ||
          loadGroupCache(targetId)?.snapshot.groupAccess?.attendanceFolderId ||
          loadGroupCache(rawTargetId)?.snapshot.groupAccess?.attendanceFolderId;

        clearLocalDriveAttendanceStateForFolder(folderIdToTrash);

        // Instant UI + local cache cleanup (0ms wait)
        if (activeSession.isDemo && !accessTokenRef.current) {
          delete demoSnapshotsRef.current[`group:${rawTargetId}`];
          delete demoSnapshotsRef.current[`group:${targetId}`];
          setExistingGroups((prev) =>
            prev.filter((g) => g.id !== rawTargetId && g.id !== targetId)
          );
          const nextOwnedDemo = loadOwnedGroupsCache().filter(
            (g) => g.id !== rawTargetId && g.id !== targetId
          );
          saveOwnedGroupsCache(nextOwnedDemo);
        } else {
          if (isDriveGroup) {
            addPendingTrashGroupId(targetId, {
              groupName: cleanName,
            });
          }
          const nextOwned = dedupeGroupSummaries([
            ...loadOwnedGroupsCache(),
            ...existingGroups,
          ]).filter((g) => g.id !== rawTargetId && g.id !== targetId && !deletedGroupIdsRef.current.has(g.id));
          setExistingGroups(nextOwned);
          saveOwnedGroupsCache(nextOwned);
          removeGroupCache(rawTargetId);
          removeGroupCache(targetId);
          invalidateSpreadsheetCache(rawTargetId);
          invalidateSpreadsheetCache(targetId);
          removeJoinedGroup(rawTargetId);
          setJoinedGroups(removeJoinedGroup(targetId));
          clearWorkspaceSingersLocalStorage({
            mode: 'create-group',
            spreadsheetId: rawTargetId,
          });
          if (targetId !== rawTargetId) {
            clearWorkspaceSingersLocalStorage({
              mode: 'create-group',
              spreadsheetId: targetId,
            });
          }
        }

        activeWorkspaceKeyRef.current = '';
        setShareModalOpen(false);
        setTrashSummaryModalOpen(false);
        setSession(null);
        setStage('hub');
        setConfirmDialog((d) => ({ ...d, isOpen: false }));

        // Background Drive trash strictly without popups / COOP calls
        if (isDriveGroup) {
          void (async () => {
            const isOfflineNow =
              typeof navigator !== 'undefined' && navigator.onLine === false;
            if (isOfflineNow) return;
            const silentToken = await getFreshDriveAccessToken({
              emailHint: activeUserEmail,
            });
            if (!silentToken) return;
            try {
              await trashDriveSpreadsheet(silentToken, targetId, {
                attendanceFolderId: folderIdToTrash,
                groupName: cleanName,
              });
              removePendingTrashGroupId(targetId);
            } catch (err) {
              if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 403)) {
                invalidateAccessToken();
                setAccessToken(null);
              }
              if (
                err instanceof GoogleWorkspaceError &&
                (err.status === 403 || err.status === 404 || err.status === 410)
              ) {
                removePendingTrashGroupId(targetId);
                console.warn(
                  `[ATRIL Drive] Grupo omitido al enviar a papelera (${err.status}): ${targetId}`
                );
              } else {
                addPendingTrashGroupId(targetId, {
                  groupName: cleanName,
                });
              }
            }
          })();
        }
      },
    });
  };

  const handleRequestRemoveJoinedGroup = (spreadsheetId: string) => {
    const target = joinedGroups.find((g) => g.spreadsheetId === spreadsheetId);
    const cleanName = cleanGroupTitle(target?.name || '') || 'GRUPO';
    setConfirmDialog({
      isOpen: true,
      title: `Eliminar grupo "${cleanName}"`,
      message: `¿Estás seguro que deseas eliminar "${cleanName}" de tus grupos guardados? Podrás volver a unirte si tienes el enlace.`,
      confirmLabel: 'Sí, Eliminar',
      tone: 'danger',
      onConfirm: () => {
        setJoinedGroups(removeJoinedGroup(spreadsheetId));
        const stillOwned = existingGroups.some((g) => g.id === spreadsheetId);
        if (!stillOwned) {
          removeGroupCache(spreadsheetId);
        }
        setConfirmDialog((d) => ({ ...d, isOpen: false }));
      },
    });
  };

  const handleReclaimActiveTab = () => {
    singleTabClaimRef.current();
    isTabSupersededRef.current = false;
    setIsTabSuperseded(false);
    refreshWorkspaceCacheFromLocalStorage();

    const trashSet = new Set([
      ...deletedGroupIdsRef.current,
      ...loadPendingTrashGroupIds(),
    ]);
    const latestOwned = loadOwnedGroupsCache().filter((g) => !trashSet.has(g.id));
    setExistingGroups(latestOwned);
    const latestJoined = excludeOwnedFromJoinedGroups(
      loadJoinedGroups(),
      latestOwned,
      promotedGroupIdMapRef.current
    );
    setJoinedGroups(latestJoined);

    const activeSess = sessionRef.current;
    if (stageRef.current === 'workspace' && activeSess && !activeSess.isDemo) {
      if (activeSess.mode === 'personal') {
        const personalCached = loadPersonalCache();
        if (personalCached) {
          applySnapshot(personalCached.snapshot, {
            lastSyncedAt: getCacheLastSyncedAt(personalCached),
          });
        }
      } else if (activeSess.spreadsheetId) {
        const gid = promotedGroupIdMapRef.current[activeSess.spreadsheetId] || activeSess.spreadsheetId;
        const groupCached = loadGroupCache(gid);
        if (activeSess.mode === 'create-group') {
          if (trashSet.has(gid) || (!latestOwned.some((g) => g.id === gid) && !groupCached)) {
            activeWorkspaceKeyRef.current = '';
            setSession(null);
            setStage('hub');
          } else if (groupCached) {
            applySnapshot(groupCached.snapshot, {
              lastSyncedAt: getCacheLastSyncedAt(groupCached),
            });
            setJoinedDevices(groupCached.snapshot.groupAccess?.joinedDevices || []);
            setBlockedDevices(groupCached.snapshot.groupAccess?.blockedDevices || []);
          }
        } else if (activeSess.mode === 'join-group') {
          if (trashSet.has(gid) || groupCached?.lastAccessBlocked) {
            evictDeletedGroupForMember(gid);
          } else if (groupCached) {
            applySnapshot(groupCached.snapshot, {
              lastSyncedAt: getCacheLastSyncedAt(groupCached),
            });
            setJoinedDevices(groupCached.snapshot.groupAccess?.joinedDevices || []);
            setBlockedDevices(groupCached.snapshot.groupAccess?.blockedDevices || []);
          }
        }
      }
    }

    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      refreshSupportPhoneInBackground(1_000);
      if (stageRef.current === 'hub' || stageRef.current === 'workspace') {
        void runAutoBackgroundSyncRef.current(false);
      }
      if (stageRef.current === 'workspace' && activeSess?.mode === 'join-group') {
        void syncJoinedGroupInBackground('focus');
      }
    }
  };

  const hubModalRef = useRef(hubModal);
  hubModalRef.current = hubModal;
  const isLoadingWorkspaceRef = useRef(isLoadingWorkspace);
  isLoadingWorkspaceRef.current = isLoadingWorkspace;

  const resetWorkspaceNavState = useCallback(() => {
    setInitialWorkspaceNav(null);
    const def: WorkspaceNavigationState = {
      view: 'generos',
      activeContextMode: 'generos',
      activeGenero: '',
      activeRitmo: '',
      activeRepertorio: 'rep1',
      activeSongId: '',
      currentPlayingIndex: -1,
      modal: 'none',
    };
    workspaceNavRef.current = def;
    setWorkspaceNavState(def);
  }, []);

  const handleWorkspaceNavigationChange = useCallback((nav: WorkspaceNavigationState) => {
    const prev = workspaceNavRef.current;
    if (
      prev.view === nav.view &&
      prev.activeContextMode === nav.activeContextMode &&
      prev.activeGenero === nav.activeGenero &&
      prev.activeRitmo === nav.activeRitmo &&
      prev.activeRepertorio === nav.activeRepertorio &&
      prev.activeSongId === nav.activeSongId &&
      prev.currentPlayingIndex === nav.currentPlayingIndex &&
      prev.modal === nav.modal
    ) {
      return;
    }
    workspaceNavRef.current = nav;
    setWorkspaceNavState(nav);
  }, []);

  const handleWorkspaceRequestBack = useCallback((): boolean => {
    if (
      typeof window !== 'undefined' &&
      lastPushedHistoryRef.current &&
      lastPushedHistoryRef.current.depth > 0
    ) {
      window.history.back();
      return true;
    }
    return false;
  }, []);

  const closeModalViaHistory = useCallback((fallbackClose: () => void) => {
    fallbackClose();
  }, []);

  // Keep PrivacyPolicyModal closeable via browser/mobile Back even on google-connect / activation stages
  useEffect(() => {
    if (typeof window === 'undefined' || !privacyModalOpen) return;
    if (stage !== 'google-connect' && stage !== 'activation') return;

    let poppedByBack = false;
    try {
      const current = window.history.state as { __atrilPrivacyModal?: boolean } | null;
      if (!current?.__atrilPrivacyModal) {
        window.history.pushState({ __atrilPrivacyModal: true }, '', window.location.href);
      }
    } catch {
      // ignore history API restriction
    }

    const onPop = () => {
      poppedByBack = true;
      setPrivacyModalOpen(false);
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (!poppedByBack) {
        try {
          const current = window.history.state as { __atrilPrivacyModal?: boolean } | null;
          if (current?.__atrilPrivacyModal) {
            window.history.back();
          }
        } catch {
          // ignore
        }
      }
    };
  }, [privacyModalOpen, stage]);

  // Refresh joined/blocked member counts when opening Papelera y Resumen for a created group
  useEffect(() => {
    if (!trashSummaryModalOpen || !isOnline) return;
    if (session?.mode === 'create-group' && session.isAdmin) {
      void handleRefreshAccessLists(false);
    }
  }, [trashSummaryModalOpen, isOnline, session?.mode, session?.isAdmin, handleRefreshAccessLists]);

  // Synchronize internal navigation + modals with browser History API (Mobile Back support)
  useEffect(() => {
    if (typeof window === 'undefined' || isTabSuperseded) return;
    if (stage !== 'hub' && stage !== 'workspace') return;
    if (isApplyingPopstateRef.current) return;

    const topModal: AtrilModalName = privacyModalOpen
      ? 'privacy'
      : trashSummaryModalOpen
        ? 'trash-summary'
        : shareModalOpen
          ? 'share'
          : importPersonalModalOpen
            ? 'import'
            : licenseModalOpen
              ? 'license'
              : stage === 'hub' && hubModal === 'create'
                ? 'create-group'
                : stage === 'hub' && hubModal === 'join'
                  ? 'join-group'
                  : stage === 'workspace' && workspaceNavState.modal !== 'none'
                    ? workspaceNavState.modal
                    : 'none';

    const wsKey =
      stage === 'workspace' && session
        ? session.mode === 'personal'
          ? 'personal:main'
          : `${session.mode}:${session.spreadsheetId || session.clientKey || session.workspaceName}`
        : undefined;

    const payload: AtrilHistoryPayload =
      stage === 'hub'
        ? { stage: 'hub', modal: topModal }
        : {
            stage: 'workspace',
            workspaceKey: wsKey,
            view: workspaceNavState.view,
            contextMode: workspaceNavState.activeContextMode,
            genero: workspaceNavState.activeGenero,
            ritmo: workspaceNavState.activeRitmo,
            repertorioId: workspaceNavState.activeRepertorio,
            songId: workspaceNavState.activeSongId,
            playingIndex: workspaceNavState.currentPlayingIndex,
            modal: topModal,
          };

    const prevState = lastPushedHistoryRef.current;

    if (!prevState) {
      const trail = buildHistorySeedTrail(payload);
      try {
        window.history.replaceState(trail[0], '', window.location.href);
        for (let i = 1; i < trail.length; i += 1) {
          window.history.pushState(trail[i], '', window.location.href);
        }
        lastPushedHistoryRef.current = trail[trail.length - 1];
      } catch {
        // ignore history API restriction
      }
      return;
    }

    // Closing any modal cleanly in-app (X / Cancel) pops its single history entry without re-opening or pushing duplicates
    if (
      prevState.stage === payload.stage &&
      prevState.modal !== 'none' &&
      payload.modal === 'none'
    ) {
      const currentHist = window.history.state;
      if (
        isAtrilHistoryState(currentHist) &&
        currentHist.modal !== 'none' &&
        currentHist.depth > 0
      ) {
        dismissingModalPopRef.current = true;
        lastPushedHistoryRef.current = buildAtrilHistoryState(
          payload,
          Math.max(0, currentHist.depth - 1)
        );
        try {
          window.history.back();
        } catch {
          dismissingModalPopRef.current = false;
        }
        const resetTimer = setTimeout(() => {
          dismissingModalPopRef.current = false;
        }, 250);
        return () => clearTimeout(resetTimer);
      }

      const replaced = buildAtrilHistoryState(payload, prevState.depth);
      lastPushedHistoryRef.current = replaced;
      try {
        window.history.replaceState(replaced, '', window.location.href);
      } catch {
        // ignore
      }
      return;
    }

    if (areAtrilHistoryPayloadsEquivalent(prevState, payload)) {
      return;
    }

    const currentHistState = window.history.state;
    const hasActiveModalSlot =
      payload.modal !== 'none' &&
      isAtrilHistoryState(currentHistState) &&
      currentHistState.modal !== 'none';

    if (hasActiveModalSlot || shouldReplaceHistoryEntry(prevState, payload)) {
      const replaced = buildAtrilHistoryState(payload, prevState.depth);
      lastPushedHistoryRef.current = replaced;
      try {
        window.history.replaceState(replaced, '', window.location.href);
      } catch {
        // ignore
      }
      return;
    }

    const pushed = buildAtrilHistoryState(payload, prevState.depth + 1);
    lastPushedHistoryRef.current = pushed;
    try {
      window.history.pushState(pushed, '', window.location.href);
    } catch {
      // ignore
    }
  }, [
    stage,
    session,
    workspaceNavState,
    hubModal,
    shareModalOpen,
    importPersonalModalOpen,
    licenseModalOpen,
    privacyModalOpen,
    trashSummaryModalOpen,
    isTabSuperseded,
  ]);

  // Persist last opened screen & song so reload resumes cleanly
  useEffect(() => {
    if (isTabSuperseded) return;
    if (stage === 'hub') {
      saveLastNavigation({
        stage: 'hub',
        updatedAt: new Date().toISOString(),
      });
      return;
    }
    if (stage === 'workspace' && session && !session.isDemo) {
      const wsKey =
        session.mode === 'personal'
          ? 'personal:main'
          : `${session.mode}:${session.spreadsheetId || session.clientKey || session.workspaceName}`;
      saveLastNavigation({
        stage: 'workspace',
        mode: session.mode,
        workspaceKey: wsKey,
        spreadsheetId: session.spreadsheetId,
        workspaceName: session.workspaceName,
        view: workspaceNavState.view === 'creador' ? 'generos' : workspaceNavState.view,
        activeContextMode: workspaceNavState.activeContextMode,
        activeGenero: workspaceNavState.activeGenero,
        activeRitmo: workspaceNavState.activeRitmo,
        activeRepertorio: workspaceNavState.activeRepertorio,
        activeSongId: workspaceNavState.activeSongId,
        currentPlayingIndex: workspaceNavState.currentPlayingIndex,
        updatedAt: new Date().toISOString(),
      });
    }
  }, [stage, session, workspaceNavState, isTabSuperseded]);

  if (isTabSuperseded) {
    return (
      <div className="min-h-[100dvh] bg-slate-100 dark:bg-slate-950 flex items-center justify-center p-6 pt-[calc(1.5rem+env(safe-area-inset-top))] pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl p-8 text-center">
          <AtrilBrandIcon alt="ATRIL" className="mx-auto mb-5 h-16 w-16 rounded-2xl shadow-lg" />
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 mb-2">
            Atril está abierto en otra pestaña
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mb-6 leading-relaxed">
            Para evitar conflictos de sincronización y consultas duplicadas, solo puede haber una pestaña activa a la vez.
          </p>
          <button
            type="button"
            onClick={handleReclaimActiveTab}
            className="inline-flex w-full items-center justify-center rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 px-5 py-3 text-sm font-bold text-white shadow-sm transition-colors cursor-pointer"
          >
            Usar aquí
          </button>
        </div>
      </div>
    );
  }

  if (stage === 'loading') {
    return (
      <div className="min-h-[100dvh] bg-slate-100 dark:bg-slate-950 flex flex-col items-center justify-center gap-4 p-6 text-center">
        <AtrilBrandIcon alt="ATRIL" className="h-20 w-20 rounded-2xl shadow-2xl" />
        <div className="space-y-1">
          <p className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100">
            ATRIL
          </p>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
            {joinSyncStatusText || 'Cargando repertorio...'}
          </p>
        </div>
      </div>
    );
  }

  const { pending: pendingGroupRequests, approved: approvedGroupMembers } =
    partitionGroupAccessEntries({
      joinedDevices,
      approvedDevices: groupAccess.approvedDevices,
      rejectedDevices: groupAccess.rejectedDevices,
      blockedDevices,
      blockedEmails: groupAccess.blockedEmails,
      ownerEmail: groupAccess.ownerEmail || activeUserEmail,
      ownerDeviceId: deviceIdRef.current,
    });

  return (
    <>
      {stage === 'activation' && (
        <ActivationScreen
          deviceId={deviceId}
          userEmail={pendingEmail || boundAccount?.email || googleUser?.email || ''}
          generatedCode={generatedCode}
          supportPhone={supportPhone}
          externalError={activationNotice}
          onClearExternalError={() => setActivationNotice(null)}
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          onActivated={(payload) => {
            void handleActivated(payload);
          }}
          onSwitchAccount={
            !boundAccount
              ? () => {
                  void handleSwitchPendingAccount();
                }
              : undefined
          }
        />
      )}

      {stage === 'google-connect' && (
        <GoogleConnectScreen
          isConnecting={isAuthBusy}
          errorMsg={authError}
          lockedEmail={boundAccount?.email ?? null}
          isGuestGroupJoin={hasPendingSharedGroup}
          pendingGroupName={pendingSharedGroupTitle}
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          onSignIn={() => {
            void handleGoogleSignIn({ allowRedirect: true });
          }}
          onOpenPrivacy={() => setPrivacyModalOpen(true)}
        />
      )}

      {stage === 'pending-approval' && pendingApprovalGroup && (
        <PendingGroupApprovalScreen
          groupName={pendingApprovalGroup.groupName}
          userName={
            googleUser?.displayName ||
            boundAccount?.displayName ||
            loadMemberDisplayName() ||
            null
          }
          userEmail={googleUser?.email || boundAccount?.email || null}
          isChecking={isCheckingPendingApproval}
          isAutoSyncing={isAutoSyncingPendingApproval}
          errorMsg={pendingApprovalError}
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          onCheckStatus={() => {
            pendingApprovalAutoRetryCountRef.current = 0;
            void checkPendingApprovalStatus(true);
          }}
          onBack={() => {
            if (pendingApprovalRetryTimerRef.current) {
              clearTimeout(pendingApprovalRetryTimerRef.current);
              pendingApprovalRetryTimerRef.current = null;
            }
            pendingApprovalAutoRetryCountRef.current = 0;
            setIsAutoSyncingPendingApproval(false);
            setPendingApprovalGroup(null);
            setPendingApprovalError(null);
            setPendingSharedGroupLink(null);
            cleanSharedGroupUrlInSameTab();
            setStage(getFallbackStageForAuthState());
          }}
        />
      )}

      {stage === 'hub' && (
        <ModeHubScreen
          userEmail={googleUser?.email ?? boundAccount?.email ?? null}
          userName={googleUser?.displayName ?? boundAccount?.displayName ?? null}
          isOnline={isOnline}
          hasLiveToken={Boolean(accessToken)}
          hasPendingSync={hasPendingCloudSync()}
          defaultMemberName={loadMemberDisplayName()}
          deviceId={deviceId}
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          isFullscreen={isFullscreen}
          onToggleFullscreen={handleToggleFullscreen}
          existingGroups={existingGroups}
          joinedGroups={excludeOwnedFromJoinedGroups(
            joinedGroups,
            existingGroups,
            promotedGroupIdMapRef.current
          )}
          isLoadingAction={isLoadingWorkspace || isAuthBusy}
          errorMsg={hubError || authError}
          activeModal={hubModal}
          onActiveModalChange={setHubModal}
          onOpenPersonal={() => {
            resetWorkspaceNavState();
            void handleOpenPersonal();
          }}
          onCreateGroup={(name) => {
            resetWorkspaceNavState();
            void handleCreateGroup(name);
          }}
          onOpenExistingGroup={(sheet) => {
            resetWorkspaceNavState();
            void handleOpenExistingGroup(sheet);
          }}
          onJoinGroup={(link, memberName) => {
            resetWorkspaceNavState();
            void handleJoinGroup(link, memberName);
          }}
          onRemoveJoinedGroup={(sheetId) => {
            handleRequestRemoveJoinedGroup(sheetId);
          }}
          onOpenLicenseInfo={() => setLicenseModalOpen(true)}
          onConnectGoogle={() => {
            void handleHubSync();
          }}
          needsGoogleReconnect={needsGoogleReconnect}
          onReconnectGoogle={() => {
            void handleGoogleSignIn({ allowRedirect: true });
          }}
          onClearError={() => {
            setHubError(null);
            setAuthError(null);
          }}
          onOpenPrivacy={() => setPrivacyModalOpen(true)}
        />
      )}

      {stage === 'workspace' && session && (
        <AtrilWorkspace
          key={
            session.mode === 'personal'
              ? 'personal:main'
              : `${session.mode}:${session.clientKey || session.spreadsheetId || session.workspaceName}`
          }
          session={session}
          deviceId={deviceId}
          isOnline={isOnline}
          songs={songs}
          repertorios={repertorios}
          ritmosOrder={ritmosOrder}
          isSyncing={isSyncing}
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          isFullscreen={isFullscreen}
          onToggleFullscreen={handleToggleFullscreen}
          trashCount={trash.length}
          initialNavigation={initialWorkspaceNav}
          externalNavCommand={externalWorkspaceNavCommand}
          onNavigationChange={handleWorkspaceNavigationChange}
          onRequestBack={handleWorkspaceRequestBack}
          onReloadFromCloud={() => {
            void handleReloadFromCloud();
          }}
          onOpenTrashSummary={
            session.isAdmin ? () => setTrashSummaryModalOpen(true) : undefined
          }
          onBackToHub={() => {
            if (debounceTimerRef.current) {
              clearTimeout(debounceTimerRef.current);
              debounceTimerRef.current = null;
              flushCoalescedCloudSync();
            }
            const fallback = getFallbackStageForAuthState();
            activeWorkspaceKeyRef.current = '';
            setWorkspaceSyncNotice(null);
            setTrashSummaryModalOpen(false);
            cleanSharedGroupUrlInSameTab();
            resetWorkspaceNavState();
            if (fallback !== 'hub') {
              setSession(null);
            }
            setStage(fallback);
          }}
          onOpenShareModal={() => setShareModalOpen(true)}
          onDeleteGroup={
            session.mode === 'create-group' && session.isAdmin
              ? handleDeleteCurrentGroup
              : undefined
          }
          onOpenImportModal={
            session.isAdmin &&
            (session.mode === 'create-group' ||
              (session.mode === 'personal' && existingGroups.length > 0))
              ? () => setImportPersonalModalOpen(true)
              : undefined
          }
          importButtonLabel={
            session.mode === 'personal' ? 'De un Grupo' : 'De Mi Repertorio'
          }
          onSaveSong={handleSaveSong}
          onDeleteSong={handleDeleteSong}
          onUpdateSingerKey={handleUpdateSingerKey}
          onSaveRepertorios={handleSaveRepertorios}
          onDeleteRepertorio={handleDeleteRepertorio}
          onSaveSongsOrder={handleSaveSongsOrder}
          onSaveRitmosOrder={handleSaveRitmosOrder}
          onDeleteContextSinger={handleDeleteContextSinger}
          syncNotice={workspaceSyncNotice}
          onDismissSyncNotice={() => setWorkspaceSyncNotice(null)}
          onReconnectGoogle={() => {
            void handleGoogleSignIn({ allowRedirect: true });
          }}
        />
      )}

      <ShareGroupModal
        isOpen={shareModalOpen && !isTabSuperseded}
        groupName={session?.workspaceName ?? ''}
        spreadsheetId={session?.spreadsheetId ?? null}
        attendanceFolderId={groupAccess.attendanceFolderId}
        spreadsheetUrl={session?.spreadsheetUrl ?? null}
        isPublicReadOnly={Boolean(session?.isPublicReadOnly)}
        isEnablingShare={isEnablingShare}
        isOnline={isOnline}
        isSyncing={isSyncing}
        hasLiveToken={Boolean(accessToken)}
        pendingDevices={pendingGroupRequests}
        approvedDevices={approvedGroupMembers}
        rejectedDevices={groupAccess.rejectedDevices || []}
        joinedDevices={joinedDevices}
        blockedDevices={blockedDevices}
        onRefreshAccessLists={handleRefreshAccessLists}
        onEnablePublicSharing={handleEnablePublicSharing}
        onSyncNow={async () => {
          if (accessTokenRef.current) {
            await handleReloadFromCloud();
            return;
          }
          const tok = await handleGoogleSignIn({ allowRedirect: true });
          if (tok) {
            await handleReloadFromCloud();
          }
        }}
        onApproveDevice={handleApproveGroupDevice}
        onRejectDevice={handleRejectGroupDevice}
        onBlockDevice={handleBlockGroupDevice}
        onUnblockDevice={handleUnblockGroupDevice}
        accessError={shareAccessError}
        onClose={() => {
          setShareAccessError(null);
          setShareModalOpen(false);
        }}
      />

      <ImportFromPersonalModal
        isOpen={importPersonalModalOpen}
        direction={session?.mode === 'personal' ? 'to-personal' : 'to-group'}
        sourceGroups={existingGroups}
        onLoadSongs={handleLoadSourceSongs}
        existingTargetSongs={songs}
        onImportSongs={handleImportSongsFromModal}
        onClose={() => closeModalViaHistory(() => setImportPersonalModalOpen(false))}
      />

      <LicenseInfoModal
        isOpen={licenseModalOpen}
        isActivated={isActivated}
        activationCode={generatedCode}
        deviceId={deviceId}
        supportPhone={supportPhone}
        onClose={() => closeModalViaHistory(() => setLicenseModalOpen(false))}
      />

      <TrashAndSummaryModal
        isOpen={trashSummaryModalOpen && !isTabSuperseded && Boolean(session?.isAdmin)}
        workspaceName={session?.workspaceName || 'Mi Repertorio'}
        isGroup={session?.mode === 'create-group'}
        songs={songs}
        repertorios={repertorios}
        trash={trash}
        joinedCount={pendingGroupRequests.length + approvedGroupMembers.length}
        blockedCount={blockedDevices.length}
        onRestoreSong={handleRestoreTrashSong}
        onPermanentDeleteSong={handlePermanentDeleteTrashSong}
        onSelectSong={(song) => {
          setTrashSummaryModalOpen(false);
          externalCommandSeqRef.current += 1;
          setExternalWorkspaceNavCommand({
            view: 'visor',
            activeContextMode: 'generos',
            activeGenero: song.genero,
            activeRitmo: song.ritmo,
            activeRepertorio: 'rep1',
            activeSongId: song.id,
            currentPlayingIndex: -1,
            modal: 'none',
            seq: externalCommandSeqRef.current,
          });
        }}
        onClose={() => setTrashSummaryModalOpen(false)}
      />

      <PrivacyPolicyModal
        isOpen={privacyModalOpen && !isTabSuperseded}
        onClose={() => setPrivacyModalOpen(false)}
      />

      <ConfirmActionDialog
        dialog={confirmDialog}
        isBusy={isConfirmBusy}
        onClose={() => setConfirmDialog((d) => ({ ...d, isOpen: false }))}
      />
    </>
  );
}
