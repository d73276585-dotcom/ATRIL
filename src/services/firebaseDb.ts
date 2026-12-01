import type { User } from './firebaseAuth';
import type {
  AtrilRepertoireSnapshot,
  GroupDeviceEntry,
} from '../types/repertoire';
import type { DriveSheetSummary } from './googleWorkspace';
import { BLUEPRINT_LIMITS, sanitizeFirestoreId } from './firestoreDataModel';

/**
 * ATRIL stores and syncs all personal and group data directly via Google Drive (drive.file)
 * and local device storage (localStorage / IndexedDB).
 * Runtime Cloud Firestore network calls are intentionally disabled to avoid permission
 * errors and 10s backend connection timeouts on offline/public clients.
 */

export const db = null;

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
    authInfo: {},
    operationType,
    path,
  };
  throw new Error(JSON.stringify(errInfo));
}

export async function ensureUserProfile(_user: User, _deviceId: string): Promise<void> {
  // No-op: user identity & binding persist locally (IndexedDB/localStorage) + Google Drive.
}

export async function loadPersonalWorkspaceFromFirestore(_uid: string): Promise<{
  title: string;
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  snapshot: AtrilRepertoireSnapshot;
} | null> {
  return null;
}

export async function syncPersonalSnapshotIncremental(_params: {
  uid: string;
  deviceId: string;
  title?: string;
  spreadsheetId?: string | null;
  spreadsheetUrl?: string | null;
  prevSnapshot?: AtrilRepertoireSnapshot | null;
  nextSnapshot: AtrilRepertoireSnapshot;
}): Promise<void> {
  // No-op: personal workspace sync runs directly via Google Drive (drive.file) + local cache.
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
  // No-op: groups sync via Google Drive (drive.file) + local IndexedDB/localStorage cache.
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

export function buildGroupJoinDocId(groupId: string, deviceId: string): string {
  return sanitizeFirestoreId(`${groupId}__${deviceId}`, BLUEPRINT_LIMITS.ID_MAX_LEN);
}

export async function registerGroupJoinInFirestore(_params: {
  groupId: string;
  deviceId: string;
  groupOwnerUid?: string;
  name?: string;
}): Promise<void> {
  // No-op: avoids Firestore permission/network errors on member clients.
}

export async function listGroupJoinsFromFirestore(
  _groupId: string,
  _expectedOwnerUid?: string
): Promise<GroupDeviceEntry[]> {
  return [];
}

export async function removeGroupJoinInFirestore(
  _groupId: string,
  _deviceId: string
): Promise<void> {
  // No-op: managed inside Google Drive group CONFIG + local cache.
}
