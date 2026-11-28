import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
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
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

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
    msg.includes('client is offline') ||
    msg.includes('failed to get document because the client is offline')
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

  await writer.commitAll(`users/${uid}`);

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

export async function loadOwnedGroupsFromFirestore(uid: string): Promise<DriveSheetSummary[]> {
  if (!auth.currentUser || auth.currentUser.uid !== uid || !auth.currentUser.emailVerified) {
    return [];
  }
  const path = 'groups';
  try {
    const q = query(collection(db, 'groups'), where('ownerUid', '==', uid));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        id: d.id,
        name: String(data.title || `Grupo: ${d.id} - Atril`),
        webViewLink:
          typeof data.spreadsheetUrl === 'string' && data.spreadsheetUrl
            ? data.spreadsheetUrl
            : `https://docs.google.com/spreadsheets/d/${d.id}/edit`,
      };
    });
  } catch (error) {
    if (isFirestoreOfflineLikeError(error)) return [];
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadGroupSnapshotFromFirestore(groupId: string): Promise<{
  title: string;
  ownerUid: string;
  isPublicReadOnly: boolean;
  restrictedToMembers: boolean;
  snapshot: AtrilRepertoireSnapshot;
} | null> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;

  const safeGroupId = sanitizeFirestoreId(groupId, BLUEPRINT_LIMITS.ID_MAX_LEN);
  const groupPath = `groups/${safeGroupId}`;
  try {
    const groupSnap = await getDoc(doc(db, 'groups', safeGroupId));
    if (!groupSnap.exists()) return null;

    const groupData = groupSnap.data() as Record<string, unknown>;
    const isOwner = groupData.ownerUid === user.uid;
    const isPublic = Boolean(groupData.isPublicReadOnly);
    if (!isOwner && !isPublic) return null;

    const songsQuery = isOwner
      ? query(collection(db, 'groups', safeGroupId, 'songs'), where('ownerUid', '==', user.uid))
      : query(collection(db, 'groups', safeGroupId, 'songs'), where('isPublicReadOnly', '==', true));

    const repsQuery = isOwner
      ? query(collection(db, 'groups', safeGroupId, 'repertoires'), where('ownerUid', '==', user.uid))
      : query(collection(db, 'groups', safeGroupId, 'repertoires'), where('isPublicReadOnly', '==', true));

    const [songsSnap, repsSnap] = await Promise.all([getDocs(songsQuery), getDocs(repsQuery)]);

    if (isOwner) {
      knownDocIdsCache.set(`group:${safeGroupId}:root`, new Set([safeGroupId]));
      knownDocIdsCache.set(`group:${safeGroupId}:songs`, new Set(songsSnap.docs.map((d) => d.id)));
      knownDocIdsCache.set(`group:${safeGroupId}:repertoires`, new Set(repsSnap.docs.map((d) => d.id)));
    }

    const songs = sortSongsCorrelative(
      songsSnap.docs.map((d) => docToSong(d.data() as Record<string, unknown>, d.id))
    );

    const repertorios: RepertoriosMap = {};
    for (const d of repsSnap.docs) {
      const item = docToRepertoire(d.data() as Record<string, unknown>, d.id);
      repertorios[item.id] = item;
    }

    return {
      title: String(groupData.title || 'Grupo Compartido'),
      ownerUid: String(groupData.ownerUid || ''),
      isPublicReadOnly: isPublic,
      restrictedToMembers: Boolean(groupData.restrictedToMembers),
      snapshot: {
        songs,
        repertorios,
        ritmosOrder: Array.isArray(groupData.ritmosOrder)
          ? groupData.ritmosOrder.map(String)
          : [],
      },
    };
  } catch (error) {
    if (isFirestoreOfflineLikeError(error)) return null;
    handleFirestoreError(error, OperationType.GET, groupPath);
  }
}

export async function syncGroupSnapshotIncremental(params: {
  groupId: string;
  ownerUid: string;
  title: string;
  spreadsheetUrl?: string | null;
  isPublicReadOnly: boolean;
  restrictedToMembers?: boolean;
  prevSnapshot?: AtrilRepertoireSnapshot | null;
  nextSnapshot: AtrilRepertoireSnapshot;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== params.ownerUid || !user.emailVerified) return;

  const safeGroupId = sanitizeFirestoreId(params.groupId, BLUEPRINT_LIMITS.ID_MAX_LEN);
  const rootScope = `group:${safeGroupId}:root`;
  const songScope = `group:${safeGroupId}:songs`;
  const repScope = `group:${safeGroupId}:repertoires`;

  let knownRoot = getKnownSet(rootScope);
  let knownSongs = getKnownSet(songScope);
  let knownReps = getKnownSet(repScope);

  if (!knownRoot || !knownSongs || !knownReps) {
    try {
      const [rootSnap, songsSnap, repsSnap] = await Promise.all([
        getDoc(doc(db, 'groups', safeGroupId)),
        getDocs(query(collection(db, 'groups', safeGroupId, 'songs'), where('ownerUid', '==', user.uid))),
        getDocs(query(collection(db, 'groups', safeGroupId, 'repertoires'), where('ownerUid', '==', user.uid))),
      ]);
      knownRoot = new Set(rootSnap.exists() ? [safeGroupId] : []);
      knownSongs = new Set(songsSnap.docs.map((d) => d.id));
      knownReps = new Set(repsSnap.docs.map((d) => d.id));
      knownDocIdsCache.set(rootScope, knownRoot);
      knownDocIdsCache.set(songScope, knownSongs);
      knownDocIdsCache.set(repScope, knownReps);
    } catch (error) {
      if (isFirestoreOfflineLikeError(error)) return;
      handleFirestoreError(error, OperationType.LIST, `groups/${safeGroupId}`);
    }
  }

  const diff = buildFirestoreSnapshotDiff({
    prev: params.prevSnapshot,
    next: params.nextSnapshot,
  });

  const writer = new ChunkedBatchWriter();
  const groupRef = doc(db, 'groups', safeGroupId);
  const cleanTitle = clampStr(params.title || 'Grupo Compartido', BLUEPRINT_LIMITS.TITLE_MAX_LEN, 'Grupo');
  const cleanRitmos = sanitizeRitmosOrder(params.nextSnapshot.ritmosOrder || []);
  const cleanUrl = clampStr(
    params.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${safeGroupId}/edit`,
    BLUEPRINT_LIMITS.URL_MAX_LEN,
    ''
  );

  if (!knownRoot.has(safeGroupId)) {
    const createRoot: Record<string, unknown> = {
      id: safeGroupId,
      ownerUid: user.uid,
      title: cleanTitle,
      spreadsheetId: safeGroupId,
      isPublicReadOnly: Boolean(params.isPublicReadOnly),
      restrictedToMembers: Boolean(params.restrictedToMembers),
      ritmosOrder: cleanRitmos,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (cleanUrl) createRoot.spreadsheetUrl = cleanUrl;
    writer.getBatch().set(groupRef, createRoot);
  } else {
    const updateRoot: Record<string, unknown> = {
      title: cleanTitle,
      isPublicReadOnly: Boolean(params.isPublicReadOnly),
      restrictedToMembers: Boolean(params.restrictedToMembers),
      ritmosOrder: cleanRitmos,
      updatedAt: serverTimestamp(),
    };
    if (cleanUrl) updateRoot.spreadsheetUrl = cleanUrl;
    writer.getBatch().update(groupRef, updateRoot);
  }

  const shouldForcePublicSync = !knownRoot.has(safeGroupId);
  const songsToWrite = shouldForcePublicSync ? params.nextSnapshot.songs : diff.upsertSongs;

  for (const song of songsToWrite) {
    const payload = toFirestoreSongPayload(song, user.uid, params.isPublicReadOnly);
    const ref = doc(db, 'groups', safeGroupId, 'songs', payload.id);
    if (knownSongs.has(payload.id)) {
      writer.getBatch().update(ref, {
        isPublicReadOnly: payload.isPublicReadOnly,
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
      writer.getBatch().delete(doc(db, 'groups', safeGroupId, 'songs', deletedId));
    }
  }

  const repIdsToWrite = shouldForcePublicSync
    ? Object.keys(params.nextSnapshot.repertorios).map((k) => sanitizeFirestoreId(k))
    : diff.upsertRepertoireIds;

  for (const repId of repIdsToWrite) {
    const rawRep =
      params.nextSnapshot.repertorios[repId] ||
      Object.entries(params.nextSnapshot.repertorios).find(
        ([k]) => sanitizeFirestoreId(k) === repId
      )?.[1];
    if (!rawRep) continue;
    const payload = toFirestoreRepertoirePayload(repId, rawRep, user.uid, params.isPublicReadOnly);
    const ref = doc(db, 'groups', safeGroupId, 'repertoires', payload.id);
    if (knownReps.has(payload.id)) {
      writer.getBatch().update(ref, {
        isPublicReadOnly: payload.isPublicReadOnly,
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
      writer.getBatch().delete(doc(db, 'groups', safeGroupId, 'repertoires', deletedRepId));
    }
  }

  await writer.commitAll(`groups/${safeGroupId}`);

  markKnownId(rootScope, safeGroupId, true);
  for (const s of songsToWrite) {
    markKnownId(songScope, sanitizeFirestoreId(String(s.id)), true);
  }
  for (const id of diff.deleteSongIds) {
    markKnownId(songScope, id, false);
  }
  for (const id of repIdsToWrite) {
    markKnownId(repScope, id, true);
  }
  for (const id of diff.deleteRepertoireIds) {
    markKnownId(repScope, id, false);
  }
}

function timestampToIso(val: unknown): string {
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export async function registerMemberDeviceInFirestore(params: {
  groupId: string;
  deviceId: string;
  name?: string;
  email?: string;
}): Promise<{ allowed: boolean; reason?: string }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return { allowed: true };
  }

  const safeGroupId = sanitizeFirestoreId(params.groupId, BLUEPRINT_LIMITS.ID_MAX_LEN);
  const safeDeviceId = sanitizeFirestoreId(params.deviceId.toUpperCase(), BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN);
  const safeName = clampStr(params.name || user.displayName || 'Integrante', BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN, 'Integrante');
  const safeEmail = clampStr(
    (params.email || user.email || `${user.uid}@atril.local`).toLowerCase(),
    BLUEPRINT_LIMITS.EMAIL_MAX_LEN
  );

  try {
    // Check own member & device docs via scoped list queries (never trips NullPointer on missing docs)
    const [myDevicesSnap, myMemberSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'groups', safeGroupId, 'devices'),
          where('memberUid', '==', user.uid)
        )
      ),
      getDocs(
        query(
          collection(db, 'groups', safeGroupId, 'members'),
          where('memberUid', '==', user.uid)
        )
      ),
    ]);

    const blockedDevice = myDevicesSnap.docs.find(
      (d) => d.data().status === 'blocked'
    );
    const blockedMember = myMemberSnap.docs.find(
      (d) => d.data().blocked === true
    );
    if (blockedDevice || blockedMember) {
      return {
        allowed: false,
        reason:
          'Este dispositivo o cuenta está en la lista negra del grupo. El administrador retiró tu autorización.',
      };
    }

    let groupSnap;
    try {
      groupSnap = await getDoc(doc(db, 'groups', safeGroupId));
    } catch (err) {
      if (isFirestoreOfflineLikeError(err)) return { allowed: true };
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('permission') || msg.includes('insufficient')) {
        return {
          allowed: false,
          reason:
            'Este dispositivo o cuenta está en la lista negra del grupo o el grupo es privado.',
        };
      }
      handleFirestoreError(err, OperationType.GET, `groups/${safeGroupId}`);
    }

    if (!groupSnap.exists()) {
      return { allowed: true };
    }
    const groupData = groupSnap.data() as Record<string, unknown>;
    const groupOwnerUid = String(groupData.ownerUid || '');
    if (!groupData.isPublicReadOnly && groupOwnerUid !== user.uid) {
      return {
        allowed: false,
        reason: 'El administrador desactivó el enlace compartido de este grupo.',
      };
    }

    const batch = writeBatch(db);
    const existingDeviceDoc = myDevicesSnap.docs.find((d) => d.id === safeDeviceId);
    const devRef = doc(db, 'groups', safeGroupId, 'devices', safeDeviceId);
    if (!existingDeviceDoc) {
      batch.set(devRef, {
        groupId: safeGroupId,
        deviceId: safeDeviceId,
        groupOwnerUid,
        memberUid: user.uid,
        name: safeName,
        status: 'active',
        joinedAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.update(devRef, {
        name: safeName,
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const existingMemberDoc = myMemberSnap.docs.find((d) => d.id === user.uid);
    const memberRef = doc(db, 'groups', safeGroupId, 'members', user.uid);
    if (!existingMemberDoc) {
      batch.set(memberRef, {
        groupId: safeGroupId,
        memberUid: user.uid,
        groupOwnerUid,
        deviceId: safeDeviceId,
        email: safeEmail,
        displayName: safeName,
        blocked: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.update(memberRef, {
        deviceId: safeDeviceId,
        email: safeEmail,
        displayName: safeName,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return { allowed: true };
  } catch (error) {
    if (isFirestoreOfflineLikeError(error)) return { allowed: true };
    const msg = error instanceof Error ? error.message.toLowerCase() : '';
    if (msg.includes('permission') || msg.includes('insufficient')) {
      return {
        allowed: false,
        reason:
          'Este dispositivo o cuenta está en la lista negra del grupo. El administrador retiró tu autorización.',
      };
    }
    handleFirestoreError(error, OperationType.WRITE, `groups/${safeGroupId}/devices/${safeDeviceId}`);
  }
}

export interface ExtendedGroupDeviceEntry extends GroupDeviceEntry {
  memberUid?: string;
}

export async function listGroupAccessFromFirestore(groupId: string): Promise<{
  joinedDevices: ExtendedGroupDeviceEntry[];
  blockedDevices: ExtendedGroupDeviceEntry[];
  blockedEmails: string[];
}> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return { joinedDevices: [], blockedDevices: [], blockedEmails: [] };
  }
  const safeGroupId = sanitizeFirestoreId(groupId, BLUEPRINT_LIMITS.ID_MAX_LEN);
  try {
    const [devicesSnap, blockedSnap, membersSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'groups', safeGroupId, 'devices'),
          where('groupOwnerUid', '==', user.uid)
        )
      ),
      getDocs(
        query(
          collection(db, 'groups', safeGroupId, 'blocked'),
          where('groupOwnerUid', '==', user.uid)
        )
      ),
      getDocs(
        query(
          collection(db, 'groups', safeGroupId, 'members'),
          where('groupOwnerUid', '==', user.uid)
        )
      ),
    ]);

    const memberByUid = new Map<string, { email?: string; blocked?: boolean }>();
    const blockedEmailsSet = new Set<string>();
    for (const m of membersSnap.docs) {
      const data = m.data() as Record<string, unknown>;
      const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : undefined;
      const blocked = Boolean(data.blocked);
      memberByUid.set(m.id, { email, blocked });
      if (blocked && email) blockedEmailsSet.add(email);
    }

    const joinedDevices: ExtendedGroupDeviceEntry[] = [];
    const blockedMap = new Map<string, ExtendedGroupDeviceEntry>();

    for (const b of blockedSnap.docs) {
      const data = b.data() as Record<string, unknown>;
      const memberUid = typeof data.memberUid === 'string' ? data.memberUid : undefined;
      const email = memberUid ? memberByUid.get(memberUid)?.email : undefined;
      if (email) blockedEmailsSet.add(email);
      blockedMap.set(b.id, {
        deviceId: String(data.deviceId || b.id),
        name: String(data.name || 'Integrante'),
        email,
        memberUid,
        joinedAt: timestampToIso(data.createdAt),
        lastSeenAt: timestampToIso(data.updatedAt),
      });
    }

    for (const d of devicesSnap.docs) {
      const data = d.data() as Record<string, unknown>;
      const memberUid = typeof data.memberUid === 'string' ? data.memberUid : undefined;
      const email = memberUid ? memberByUid.get(memberUid)?.email : undefined;
      const entry: ExtendedGroupDeviceEntry = {
        deviceId: String(data.deviceId || d.id),
        name: String(data.name || 'Integrante'),
        email,
        memberUid,
        joinedAt: timestampToIso(data.joinedAt),
        lastSeenAt: timestampToIso(data.lastSeenAt),
      };
      if (data.status === 'blocked' || blockedMap.has(d.id)) {
        blockedMap.set(d.id, entry);
      } else {
        joinedDevices.push(entry);
      }
    }

    return {
      joinedDevices,
      blockedDevices: Array.from(blockedMap.values()),
      blockedEmails: Array.from(blockedEmailsSet),
    };
  } catch (error) {
    if (isFirestoreOfflineLikeError(error)) {
      return { joinedDevices: [], blockedDevices: [], blockedEmails: [] };
    }
    handleFirestoreError(error, OperationType.LIST, `groups/${safeGroupId}/devices`);
  }
}

export async function blockGroupDeviceInFirestore(params: {
  groupId: string;
  device: ExtendedGroupDeviceEntry;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const safeGroupId = sanitizeFirestoreId(params.groupId, BLUEPRINT_LIMITS.ID_MAX_LEN);
  const safeDeviceId = sanitizeFirestoreId(params.device.deviceId.toUpperCase(), BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN);
  const safeName = clampStr(params.device.name || 'Integrante', BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN, 'Integrante');
  const targetMemberUid = params.device.memberUid
    ? sanitizeFirestoreId(params.device.memberUid, BLUEPRINT_LIMITS.ID_MAX_LEN)
    : undefined;

  try {
    const batch = writeBatch(db);
    const devRef = doc(db, 'groups', safeGroupId, 'devices', safeDeviceId);
    const existingDevs = await getDocs(
      query(
        collection(db, 'groups', safeGroupId, 'devices'),
        where('groupOwnerUid', '==', user.uid)
      )
    );
    const foundDev = existingDevs.docs.find((d) => d.id === safeDeviceId);
    const resolvedMemberUid =
      targetMemberUid ||
      (foundDev && typeof foundDev.data().memberUid === 'string'
        ? String(foundDev.data().memberUid)
        : undefined);

    if (foundDev) {
      batch.update(devRef, {
        status: 'blocked',
        updatedAt: serverTimestamp(),
      });
    }

    const blockedRef = doc(db, 'groups', safeGroupId, 'blocked', safeDeviceId);
    const blockedDocPayload: Record<string, unknown> = {
      groupId: safeGroupId,
      deviceId: safeDeviceId,
      groupOwnerUid: user.uid,
      name: safeName,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (resolvedMemberUid) {
      blockedDocPayload.memberUid = resolvedMemberUid;
    }
    batch.set(blockedRef, blockedDocPayload);

    if (resolvedMemberUid) {
      batch.set(doc(db, 'groups', safeGroupId, 'blocked_uids', resolvedMemberUid), {
        groupId: safeGroupId,
        uid: resolvedMemberUid,
        groupOwnerUid: user.uid,
        createdAt: serverTimestamp(),
      });
      const existingMembers = await getDocs(
        query(
          collection(db, 'groups', safeGroupId, 'members'),
          where('groupOwnerUid', '==', user.uid)
        )
      );
      if (existingMembers.docs.some((m) => m.id === resolvedMemberUid)) {
        batch.update(doc(db, 'groups', safeGroupId, 'members', resolvedMemberUid), {
          blocked: true,
          updatedAt: serverTimestamp(),
        });
      }
    }

    await batch.commit();
  } catch (error) {
    if (isFirestoreOfflineLikeError(error)) return;
    handleFirestoreError(error, OperationType.WRITE, `groups/${safeGroupId}/blocked/${safeDeviceId}`);
  }
}

export async function unblockGroupDeviceInFirestore(params: {
  groupId: string;
  device: ExtendedGroupDeviceEntry;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const safeGroupId = sanitizeFirestoreId(params.groupId, BLUEPRINT_LIMITS.ID_MAX_LEN);
  const safeDeviceId = sanitizeFirestoreId(params.device.deviceId.toUpperCase(), BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN);

  try {
    const [devicesSnap, blockedSnap, membersSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'groups', safeGroupId, 'devices'),
          where('groupOwnerUid', '==', user.uid)
        )
      ),
      getDocs(
        query(
          collection(db, 'groups', safeGroupId, 'blocked'),
          where('groupOwnerUid', '==', user.uid)
        )
      ),
      getDocs(
        query(
          collection(db, 'groups', safeGroupId, 'members'),
          where('groupOwnerUid', '==', user.uid)
        )
      ),
    ]);

    const foundDev = devicesSnap.docs.find((d) => d.id === safeDeviceId);
    const foundBlocked = blockedSnap.docs.find((d) => d.id === safeDeviceId);
    const resolvedMemberUid =
      params.device.memberUid ||
      (foundBlocked && typeof foundBlocked.data().memberUid === 'string'
        ? String(foundBlocked.data().memberUid)
        : undefined) ||
      (foundDev && typeof foundDev.data().memberUid === 'string'
        ? String(foundDev.data().memberUid)
        : undefined);

    const batch = writeBatch(db);
    if (foundBlocked) {
      batch.delete(doc(db, 'groups', safeGroupId, 'blocked', safeDeviceId));
    }
    if (foundDev) {
      batch.update(doc(db, 'groups', safeGroupId, 'devices', safeDeviceId), {
        status: 'active',
        updatedAt: serverTimestamp(),
      });
    }
    if (resolvedMemberUid) {
      batch.delete(doc(db, 'groups', safeGroupId, 'blocked_uids', resolvedMemberUid));
      if (membersSnap.docs.some((m) => m.id === resolvedMemberUid)) {
        batch.update(doc(db, 'groups', safeGroupId, 'members', resolvedMemberUid), {
          blocked: false,
          updatedAt: serverTimestamp(),
        });
      }
    }

    await batch.commit();
  } catch (error) {
    if (isFirestoreOfflineLikeError(error)) return;
    handleFirestoreError(error, OperationType.WRITE, `groups/${safeGroupId}/blocked/${safeDeviceId}`);
  }
}
