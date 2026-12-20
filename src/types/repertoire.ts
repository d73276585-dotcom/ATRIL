export type WorkspaceMode = 'personal' | 'create-group' | 'join-group';

export type AtrilView =
  | 'generos'
  | 'ritmos_genero'
  | 'lista_genero'
  | 'repertorio_detalle'
  | 'visor'
  | 'creador';

export type ContextMode = 'generos' | 'busqueda' | 'lista_genero' | 'repertorio';

export interface Song {
  id: string;
  orden: number;
  titulo: string;
  tonoOriginal: string;
  modalidad: 'MAYOR' | 'MENOR' | string;
  genero: string;
  ritmo: string;
  letraConAcordes: string;
  tonosCantantes: Record<string, string>;
}

export interface RepertoireItem {
  id: string;
  nombre: string;
  cantante: string;
  canciones: string[];
  cantantesCanciones: Record<string, string>;
  colores: Record<string, string>;
}

export type RepertoriosMap = Record<string, RepertoireItem>;

export interface GroupMember {
  email: string;
  name?: string;
  permissionId?: string;
  addedAt?: string;
}

export interface GroupDeviceEntry {
  deviceId: string;
  name: string;
  browser?: string;
  email?: string;
  status?: 'pending' | 'approved';
  joinedAt: string;
  lastSeenAt: string;
}

export interface GroupAccessConfig {
  ownerUid?: string;
  ownerEmail?: string;
  attendanceFolderId?: string;
  accessLogFileId?: string;
  restrictedToMembers: boolean;
  members: GroupMember[];
  blockedEmails: string[];
  approvedDevices?: GroupDeviceEntry[];
  rejectedDevices?: GroupDeviceEntry[];
  joinedDevices?: GroupDeviceEntry[];
  blockedDevices?: GroupDeviceEntry[];
  deleted?: boolean;
  status?: 'ACTIVE' | 'DELETED' | string;
  deletedAt?: string;
}

export interface GroupAccessLogFile {
  joins: GroupDeviceEntry[];
}

export interface SavedJoinedGroup {
  spreadsheetId: string;
  name: string;
  inviteLink: string;
  lastOpenedAt: string;
  joined?: boolean;
  joinedAt?: string;
}

export interface AtrilDeletedSongBackup extends Song {
  deletedAt?: string;
}

export interface AtrilRepertoireSnapshot {
  songs: Song[];
  repertorios: RepertoriosMap;
  ritmosOrder: string[];
  groupAccess?: GroupAccessConfig;
  trash?: AtrilDeletedSongBackup[];
}

export interface ActivationRecord {
  deviceId: string;
  email?: string;
  requestCode: string;
  codigo?: string;
  activated: boolean;
  activatedAt?: string;
  sheetRowInfo?: string;
}

export interface BoundGoogleAccount {
  email: string;
  displayName: string;
  boundAt: string;
}

export interface CachedWorkspaceRecord {
  title: string;
  spreadsheetId?: string | null;
  spreadsheetUrl?: string | null;
  isPublicReadOnly?: boolean;
  snapshot: AtrilRepertoireSnapshot;
  syncedSnapshot?: AtrilRepertoireSnapshot;
  updatedAt: string;
  lastSyncedAt?: string;
  pendingSync?: boolean;
  lastAccessBlocked?: boolean;
}

export interface WorkspaceSession {
  mode: WorkspaceMode;
  isAdmin: boolean;
  userName: string;
  workspaceName: string;
  spreadsheetId: string | null;
  spreadsheetUrl: string | null;
  shareInviteUrl: string | null;
  isPublicReadOnly: boolean;
  isDemo?: boolean;
  clientKey?: string;
}

export interface ConfirmDialogState {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  tone: 'danger' | 'primary';
  onConfirm: () => Promise<void> | void;
}

export interface SingerSelectModalState {
  isOpen: boolean;
  type: 'global' | 'repertorio_general' | 'repertorio_cancion';
  songId: string | null;
  currentValue: string;
}
