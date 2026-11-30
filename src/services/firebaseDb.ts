import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type WriteBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { auth, firebaseApp } from './firebaseAuth';
import type {
  AtrilRepertoireSnapshot,
  GroupDeviceEntry,
  RepertoireItem,
  RepertoriosMap,
  Song,
} from '../types/repertoire';
import type { DriveSheetSummary } from './googleWorkspace';
import {
  BLUEPRINT_LIMITS,
  buildFirestoreSnapshotDiff,
  clampStr,
  sanitizeFirestoreId,
  sanitizeRitmosOrder,
  toFirestoreRepertoirePayload,
  toFirestoreSongPayload,
} from './firestoreDataModel';
import { sortSongsCorrelative } from '../utils/correlativeOrder';

export const db = initializeFirestore(
  firebaseApp,
  {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  },
  firebaseConfig.firestoreDatabaseId
);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  // No-op: groups and repertoire sync run primarily via Google Drive + local cache
}

const knownDocIdsCache = new Map<string, Set<string>>();

function getKnownSet(scopeKey: string): Set<string> | undefined {
  return knownDocIdsCache.get(scopeKey);
}

function markKnownId(scopeKey: string, docId: string, exists: boolean): void {
  let set = knownDocIdsCache.get(scopeKey);
  if (!set) {
    set = new Set<string>();
    knownDocIdsCache.set(scopeKey, set);
  }
  if (exists) {
    set.add(docId);
  } else {
    set.delete(docId);
  }
}

function isFirestoreOfflineLikeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: string }).code).toLowerCase()
      : '';
  return (
    code === 'unavailable' ||
    code === 'permission-denied' ||
    msg.includes('client is offline') ||
    msg.includes('failed to get document because the client is offline') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission-denied')
  );
}

class ChunkedBatchWriter {
  private batches: WriteBatch[] = [writeBatch(db)];
  private currentCount = 0;
  private readonly maxPerBatch = 380;

  getBatch(): WriteBatch {
    if (this.currentCount >= this.maxPerBatch) {
      this.batches.push(writeBatch(db));
      this.currentCount = 0;
    }
    this.currentCount += 1;
    return this.batches[this.batches.length - 1];
  }

  get totalOps(): number {
    return (this.batches.length - 1) * this.maxPerBatch + this.currentCount;
  }

  async commitAll(pathContext: string): Promise<void> {
    if (this.totalOps === 0) return;
    try {
      for (const batch of this.batches) {
        await batch.commit();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, pathContext);
    }
  }
}

export async function ensureUserProfile(user: User, deviceId: string): Promise<void> {
  if (!user.uid || !user.emailVerified) return;
  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const safeDeviceId = sanitizeFirestoreId(deviceId || 'DEV-LOCAL', BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN);
  const safeEmail = clampStr(user.email || `${user.uid}@atril.local`, BLUEPRINT_LIMITS.EMAIL_MAX_LEN);
  const safeDisplayName = clampStr(
    user.displayName || user.email || 'Usuario',
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN
  );

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email: safeEmail,
        displayName: safeDisplayName,
        deviceId: safeDeviceId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = snap.data();
      if (
        data.email !== safeEmail ||
        data.displayName !== safeDisplayName ||
        data.deviceId !== safeDeviceId
      ) {
        await updateDoc(ref, {
          email: safeEmail,
          displayName: safeDisplayName,
          deviceId: safeDeviceId,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    if (isFirestoreOfflineLikeError(error)) return;
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

function docToSong(data: Record<string, unknown>, fallbackId: string): Song {
  return {
    id: String(data.id || fallbackId),
    orden: typeof data.orden === 'number' ? data.orden : 0,
    titulo: String(data.titulo || `TEMA ${fallbackId}`),
    tonoOriginal: String(data.tonoOriginal || 'C'),
    modalidad: String(data.modalidad || 'MAYOR'),
    genero: String(data.genero || 'GENERAL'),
    ritmo: String(data.ritmo || 'GENERAL'),
    letraConAcordes: String(data.letraConAcordes || ''),
    tonosCantantes:
      data.tonosCantantes && typeof data.tonosCantantes === 'object'
        ? (data.tonosCantantes as Record<string, string>)
        : {},
  };
}

function docToRepertoire(data: Record<string, unknown>, fallbackId: string): RepertoireItem {
  return {
    id: String(data.id || fallbackId),
    nombre: String(data.nombre || fallbackId.toUpperCase()),
    cantante: String(data.cantante || ''),
    canciones: Array.isArray(data.canciones) ? data.canciones.map(String) : [],
    cantantesCanciones:
      data.cantantesCanciones && typeof data.cantantesCanciones === 'object'
        ? (data.cantantesCanciones as Record<string, string>)
        : {},
    colores:
      data.colores && typeof data.colores === 'object'
        ? (data.colores as Record<string, string>)
        : {},
  };
}

export async function loadPersonalWorkspaceFromFirestore(uid: string): Promise<{
  title: string;
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  snapshot: AtrilRepertoireSnapshot;
} | null> {
  if (!auth.currentUser || auth.currentUser.uid !== uid || !auth.currentUser.emailVerified) {
    return null;
  }
  const statePath = `users/${uid}/personal_state/main`;
  try {
    const stateSnap = await getDoc(doc(db, 'users', uid, 'personal_state', 'main'));
    if (!stateSnap.exists()) {
      return null;
    }

    const [songsSnap, repsSnap] = await Promise.all([
      getDocs(query(collection(db, 'users', uid, 'songs'), where('ownerUid', '==', uid))),
      getDocs(query(collection(db, 'users', uid, 'repertoires'), where('ownerUid', '==', uid))),
    ]);

    const songScope = `personal:${uid}:songs`;
    const repScope = `personal:${uid}:repertoires`;
    knownDocIdsCache.set(songScope, new Set(songsSnap.docs.map((d) => d.id)));
    knownDocIdsCache.set(repScope, new Set(repsSnap.docs.map((d) => d.id)));
    knownDocIdsCache.set(`personal:${uid}:state`, new Set(['main']));

    const songs = sortSongsCorrelative(
      songsSnap.docs.map((d) => docToSong(d.data() as Record<string, unknown>, d.id))
    );

    const repertorios: RepertoriosMap = {};
    for (const d of repsSnap.docs) {
      const item = docToRepertoire(d.data() as Record<string, unknown>, d.id);
      repertorios[item.id] = item;
    }

    const stateData = stateSnap.data() as Record<string, unknown>;
    const ritmosOrder = Array.isArray(stateData.ritmosOrder)
      ? stateData.ritmosOrder.map(String)
      : [];

    return {
      title: String(stateData.title || 'Mi Repertorio'),
      spreadsheetId: typeof stateData.spreadsheetId === 'string' ? stateData.spreadsheetId : undefined,
      spreadsheetUrl: typeof stateData.spreadsheetUrl === 'string' ? stateData.spreadsheetUrl : undefined,
      snapshot: {
        songs,
        repertorios,
        ritmosOrder,
      },
    };
  } catch (error) {
    if (isFirestoreOfflineLikeError(error)) return null;
    handleFirestoreError(error, OperationType.GET, statePath);
  }
}

export async function syncPersonalSnapshotIncremental(params: {
  uid: string;
  deviceId: string;
  title?: string;
  spreadsheetId?: string | null;
  spreadsheetUrl?: string | null;
  prevSnapshot?: AtrilRepertoireSnapshot | null;
  nextSnapshot: AtrilRepertoireSnapshot;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== params.uid || !user.emailVerified) return;

  await ensureUserProfile(user, params.deviceId);

  const uid = params.uid;
  const songScope = `personal:${uid}:songs`;
  const repScope = `personal:${uid}:repertoires`;
  const stateScope = `personal:${uid}:state`;

  let knownSongs = getKnownSet(songScope);
  let knownReps = getKnownSet(repScope);
  let knownState = getKnownSet(stateScope);

  if (!knownSongs || !knownReps || !knownState) {
    try {
      const [stateSnap, songsSnap, repsSnap] = await Promise.all([
        getDoc(doc(db, 'users', uid, 'personal_state', 'main')),
        getDocs(query(collection(db, 'users', uid, 'songs'), where('ownerUid', '==', uid))),
        getDocs(query(collection(db, 'users', uid, 'repertoires'), where('ownerUid', '==', uid))),
      ]);
      knownState = new Set(stateSnap.exists() ? ['main'] : []);
      knownSongs = new Set(songsSnap.docs.map((d) => d.id));
      knownReps = new Set(repsSnap.docs.map((d) => d.id));
      knownDocIdsCache.set(stateScope, knownState);
      knownDocIdsCache.set(songScope, knownSongs);
      knownDocIdsCache.set(repScope, knownReps);
    } catch (error) {
      if (isFirestoreOfflineLikeError(error)) return;
      handleFirestoreError(error, OperationType.LIST, `users/${uid}`);
    }
  }

  const diff = buildFirestoreSnapshotDiff({
    prev: params.prevSnapshot,
    next: params.nextSnapshot,
  });

  const writer = new ChunkedBatchWriter();
  const stateRef = doc(db, 'users', uid, 'personal_state', 'main');
  const cleanTitle = clampStr(params.title || 'Mi Repertorio', BLUEPRINT_LIMITS.TITLE_MAX_LEN, 'Mi Repertorio');
  const cleanRitmos = sanitizeRitmosOrder(params.nextSnapshot.ritmosOrder || []);
  const cleanSpreadsheetId = params.spreadsheetId
    ? clampStr(params.spreadsheetId, BLUEPRINT_LIMITS.ID_MAX_LEN, '')
    : undefined;
  const cleanSpreadsheetUrl = params.spreadsheetUrl
    ? clampStr(params.spreadsheetUrl, BLUEPRINT_LIMITS.URL_MAX_LEN, '')
    : undefined;

  if (!knownState.has('main')) {
    const createPayload: Record<string, unknown> = {
      ownerUid: uid,
      title: cleanTitle,
      ritmosOrder: cleanRitmos,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (cleanSpreadsheetId) createPayload.spreadsheetId = cleanSpreadsheetId;
    if (cleanSpreadsheetUrl) createPayload.spreadsheetUrl = cleanSpreadsheetUrl;
    writer.getBatch().set(stateRef, createPayload);
  } else if (diff.ritmosChanged || cleanSpreadsheetId) {
    const updatePayload: Record<string, unknown> = {
      title: cleanTitle,
      ritmosOrder: cleanRitmos,
      updatedAt: serverTimestamp(),
    };
    if (cleanSpreadsheetId) updatePayload.spreadsheetId = cleanSpreadsheetId;
    if (cleanSpreadsheetUrl) updatePayload.spreadsheetUrl = cleanSpreadsheetUrl;
    writer.getBatch().update(stateRef, updatePayload);
  }

  for (const song of diff.upsertSongs) {
    const payload = toFirestoreSongPayload(song, uid, false);
    const ref = doc(db, 'users', uid, 'songs', payload.id);
    if (knownSongs.has(payload.id)) {
      writer.getBatch().update(ref, {
        orden: payload.orden,
        titulo: payload.titulo,
        tonoOriginal: payload.tonoOriginal,
        modalidad: payload.modalidad,
        genero: payload.genero,
        ritmo: payload.ritmo,
        letraConAcordes: payload.letraConAcordes,
        tonosCantantes: payload.tonosCantantes,
        updatedAt: serverTimestamp(),
      });
    } else {
      writer.getBatch().set(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  }

  for (const deletedId of diff.deleteSongIds) {
    if (knownSongs.has(deletedId)) {
      writer.getBatch().delete(doc(db, 'users', uid, 'songs', deletedId));
    }
  }

  for (const repId of diff.upsertRepertoireIds) {
    const rawRep =
      params.nextSnapshot.repertorios[repId] ||
      Object.entries(params.nextSnapshot.repertorios).find(
        ([k]) => sanitizeFirestoreId(k) === repId
      )?.[1];
    if (!rawRep) continue;
    const payload = toFirestoreRepertoirePayload(repId, rawRep, uid, false);
    const ref = doc(db, 'users', uid, 'repertoires', payload.id);
    if (knownReps.has(payload.id)) {
      writer.getBatch().update(ref, {
        nombre: payload.nombre,
        cantante: payload.cantante,
        canciones: payload.canciones,
        cantantesCanciones: payload.cantantesCanciones,
        colores: payload.colores,
        updatedAt: serverTimestamp(),
      });
    } else {
      writer.getBatch().set(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  }

  for (const deletedRepId of diff.deleteRepertoireIds) {
    if (knownReps.has(deletedRepId)) {
      writer.getBatch().delete(doc(db, 'users', uid, 'repertoires', deletedRepId));
    }
  }

  try {
    await writer.commitAll(`users/${uid}`);
  } catch (error) {
    if (isFirestoreOfflineLikeError(error)) return;
    throw error;
  }

  markKnownId(stateScope, 'main', true);
  for (const s of diff.upsertSongs) {
    markKnownId(songScope, sanitizeFirestoreId(String(s.id)), true);
  }
  for (const id of diff.deleteSongIds) {
    markKnownId(songScope, id, false);
  }
  for (const id of diff.upsertRepertoireIds) {
    markKnownId(repScope, id, true);
  }
  for (const id of diff.deleteRepertoireIds) {
    markKnownId(repScope, id, false);
  }
}

export async function loadOwnedGroupsFromFirestore(_uid: string): Promise<DriveSheetSummary[]> {
  return [];
}

export async function loadGroupSnapshotFromFirestore(_groupId: string): Promise<{
  title: string;
  ownerUid: string;
  isPublicReadOnly: boolean;
  restrictedToMembers: boolean;
  snapshot: AtrilRepertoireSnapshot;
} | null> {
  return null;
}

export async function syncGroupSnapshotIncremental(_params: {
  groupId: string;
  ownerUid: string;
  title: string;
  spreadsheetUrl?: string | null;
  isPublicReadOnly: boolean;
  restrictedToMembers?: boolean;
  prevSnapshot?: AtrilRepertoireSnapshot | null;
  nextSnapshot: AtrilRepertoireSnapshot;
}): Promise<void> {
  // Groups are stored and synced via Google Drive (drive.file) + local IndexedDB/localStorage cache.
}

export async function registerMemberDeviceInFirestore(_params: {
  groupId: string;
  deviceId: string;
  name?: string;
  email?: string;
}): Promise<{ allowed: boolean; reason?: string }> {
  return { allowed: true };
}

export interface ExtendedGroupDeviceEntry extends GroupDeviceEntry {
  memberUid?: string;
}

export async function listGroupAccessFromFirestore(_groupId: string): Promise<{
  joinedDevices: ExtendedGroupDeviceEntry[];
  blockedDevices: ExtendedGroupDeviceEntry[];
  blockedEmails: string[];
}> {
  return { joinedDevices: [], blockedDevices: [], blockedEmails: [] };
}

export async function blockGroupDeviceInFirestore(_params: {
  groupId: string;
  device: ExtendedGroupDeviceEntry;
}): Promise<void> {
  // Handled in group Google Drive CONFIG (group_access) + local cache.
}

export async function unblockGroupDeviceInFirestore(_params: {
  groupId: string;
  device: ExtendedGroupDeviceEntry;
}): Promise<void> {
  // Handled in group Google Drive CONFIG (group_access) + local cache.
}

function firestoreTimestampToIso(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const fn = (value as { toDate?: () => Date }).toDate;
    if (typeof fn === 'function') {
      try {
        return fn.call(value).toISOString();
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function buildGroupJoinDocId(groupId: string, deviceId: string): string {
  return sanitizeFirestoreId(`${groupId}__${deviceId}`, BLUEPRINT_LIMITS.ID_MAX_LEN);
}

export async function registerGroupJoinInFirestore(params: {
  groupId: string;
  deviceId: string;
  groupOwnerUid?: string;
  name?: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const cleanGroupId = (params.groupId || '').trim();
  const cleanOwnerUid = (params.groupOwnerUid || '').trim();
  if (
    !cleanGroupId ||
    !cleanOwnerUid ||
    !BLUEPRINT_LIMITS.ID_PATTERN.test(cleanGroupId) ||
    !BLUEPRINT_LIMITS.ID_PATTERN.test(cleanOwnerUid)
  ) {
    return;
  }

  const safeDeviceId = sanitizeFirestoreId(
    params.deviceId || 'DEV-LOCAL',
    BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN
  );
  const joinId = buildGroupJoinDocId(cleanGroupId, safeDeviceId);
  const safeName = clampStr(
    (params.name || 'Integrante').trim(),
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN,
    'Integrante'
  );

  try {
    const ref = doc(db, 'group_joins', joinId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        joinId,
        groupId: cleanGroupId,
        deviceId: safeDeviceId,
        groupOwnerUid: cleanOwnerUid,
        memberUid: user.uid,
        name: safeName,
        joinedAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data() as Record<string, unknown>;
      if (existing.memberUid === user.uid && existing.groupOwnerUid === cleanOwnerUid) {
        await updateDoc(ref, {
          name: safeName,
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch {
    // Silent fallback: Drive CONFIG & local cache remain primary without blocking UI
  }
}

export async function listGroupJoinsFromFirestore(
  groupId: string,
  expectedOwnerUid?: string
): Promise<GroupDeviceEntry[]> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return [];
  const cleanGroupId = (groupId || '').trim();
  if (!cleanGroupId || !BLUEPRINT_LIMITS.ID_PATTERN.test(cleanGroupId)) return [];
  if (expectedOwnerUid && expectedOwnerUid !== user.uid) return [];

  try {
    const snap = await getDocs(
      query(
        collection(db, 'group_joins'),
        where('groupId', '==', cleanGroupId),
        where('groupOwnerUid', '==', user.uid)
      )
    );
    const fallbackIso = new Date().toISOString();
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        const joinedAt =
          firestoreTimestampToIso(data.joinedAt) ||
          firestoreTimestampToIso(data.createdAt) ||
          fallbackIso;
        const lastSeenAt =
          firestoreTimestampToIso(data.lastSeenAt) ||
          firestoreTimestampToIso(data.updatedAt) ||
          joinedAt;
        return {
          deviceId: String(data.deviceId || '').trim(),
          name: String(data.name || 'Integrante').trim() || 'Integrante',
          joinedAt,
          lastSeenAt,
        } satisfies GroupDeviceEntry;
      })
      .filter((entry) => Boolean(entry.deviceId));
  } catch {
    return [];
  }
}

export async function removeGroupJoinInFirestore(
  groupId: string,
  deviceId: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const cleanGroupId = (groupId || '').trim();
  if (!cleanGroupId || !BLUEPRINT_LIMITS.ID_PATTERN.test(cleanGroupId)) return;
  const safeDeviceId = sanitizeFirestoreId(
    deviceId || '',
    BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN
  );
  if (!safeDeviceId) return;
  const joinId = buildGroupJoinDocId(cleanGroupId, safeDeviceId);
  try {
    await deleteDoc(doc(db, 'group_joins', joinId));
  } catch {
    // Ignore if already absent or offline
  }
}

