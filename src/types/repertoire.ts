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
  email?: string;
  joinedAt: string;
  lastSeenAt: string;
}

export interface GroupAccessConfig {
  restrictedToMembers: boolean;
  members: GroupMember[];
  blockedEmails: string[];
  joinedDevices?: GroupDeviceEntry[];
  blockedDevices?: GroupDeviceEntry[];
}

export interface SavedJoinedGroup {
  spreadsheetId: string;
  name: string;
  inviteLink: string;
  lastOpenedAt: string;
}

export interface AtrilRepertoireSnapshot {
  songs: Song[];
  repertorios: RepertoriosMap;
  ritmosOrder: string[];
  groupAccess?: GroupAccessConfig;
}

export interface ActivationRecord {
  deviceId: string;
  email?: string;
  requestCode: string;
  activationKey?: string;
  activated: boolean;
  activatedAt?: string;
  driveSynced?: boolean;
  sheetRowInfo?: string;
}

export interface DriveLicenseConfig {
  app: 'ATRIL';
  version: 2;
  authorizedDeviceId: string;
  email: string;
  deviceCode: string;
  activatedAt: string;
  updatedAt: string;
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
