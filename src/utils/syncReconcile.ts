import type {
  AtrilDeletedSongBackup,
  AtrilRepertoireSnapshot,
  GroupAccessConfig,
  GroupDeviceEntry,
  RepertoireItem,
  RepertoriosMap,
  Song,
} from '../types/repertoire';

function serializeSongContent(song: Song): string {
  const sortedTonos = Object.entries(song.tonosCantantes || {}).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return JSON.stringify({
    id: String(song.id),
    orden: Number(song.orden) || 0,
    titulo: song.titulo || '',
    tonoOriginal: song.tonoOriginal || '',
    modalidad: song.modalidad || '',
    genero: song.genero || '',
    ritmo: song.ritmo || '',
    letraConAcordes: song.letraConAcordes || '',
    tonosCantantes: sortedTonos,
  });
}

function mergeRecordMap(
  base: Record<string, string> | undefined,
  local: Record<string, string> | undefined,
  cloud: Record<string, string> | undefined
): Record<string, string> {
  const b = base || {};
  const l = local || {};
  const c = cloud || {};
  const keys = new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(c)]);
  const merged: Record<string, string> = {};

  for (const key of keys) {
    const bv = b[key];
    const lv = l[key];
    const cv = c[key];

    if (lv === cv) {
      if (lv !== undefined) merged[key] = lv;
    } else if (bv !== undefined) {
      if (lv === bv) {
        if (cv !== undefined) merged[key] = cv;
      } else if (cv === bv) {
        if (lv !== undefined) merged[key] = lv;
      } else {
        // Both modified: prefer non-empty local change, else cloud
        if (lv !== undefined) merged[key] = lv;
        else if (cv !== undefined) merged[key] = cv;
      }
    } else {
      // Added in local or cloud without a base key
      if (lv !== undefined) merged[key] = lv;
      else if (cv !== undefined) merged[key] = cv;
    }
  }

  return merged;
}

function mergeSongs(
  baseSong: Song | undefined,
  localSong: Song,
  cloudSong: Song
): Song {
  const mergedTonos = mergeRecordMap(
    baseSong?.tonosCantantes,
    localSong.tonosCantantes,
    cloudSong.tonosCantantes
  );

  if (!baseSong) {
    return {
      ...cloudSong,
      ...localSong,
      tonosCantantes: mergedTonos,
    };
  }

  const pickField = <K extends keyof Song>(field: K): Song[K] => {
    const bv = baseSong[field];
    const lv = localSong[field];
    const cv = cloudSong[field];
    if (lv === cv) return lv;
    if (lv === bv) return cv;
    if (cv === bv) return lv;
    return lv;
  };

  return {
    id: String(localSong.id),
    orden: pickField('orden'),
    titulo: pickField('titulo'),
    tonoOriginal: pickField('tonoOriginal'),
    modalidad: pickField('modalidad'),
    genero: pickField('genero'),
    ritmo: pickField('ritmo'),
    letraConAcordes: pickField('letraConAcordes'),
    tonosCantantes: mergedTonos,
  };
}

function serializeRepertoire(rep: RepertoireItem): string {
  return JSON.stringify({
    id: rep.id,
    nombre: rep.nombre,
    cantante: rep.cantante,
    canciones: rep.canciones,
    cantantesCanciones: Object.entries(rep.cantantesCanciones || {}).sort(([a], [b]) =>
      a.localeCompare(b)
    ),
    colores: Object.entries(rep.colores || {}).sort(([a], [b]) => a.localeCompare(b)),
  });
}

function mergeRepertoireItem(
  baseRep: RepertoireItem | undefined,
  localRep: RepertoireItem,
  cloudRep: RepertoireItem
): RepertoireItem {
  const pickScalar = (field: 'nombre' | 'cantante') => {
    if (!baseRep) return localRep[field] || cloudRep[field];
    if (localRep[field] === cloudRep[field]) return localRep[field];
    if (localRep[field] === baseRep[field]) return cloudRep[field];
    if (cloudRep[field] === baseRep[field]) return localRep[field];
    return localRep[field];
  };

  let mergedCanciones = localRep.canciones || [];
  if (baseRep) {
    const baseJson = JSON.stringify(baseRep.canciones || []);
    const localJson = JSON.stringify(localRep.canciones || []);
    const cloudJson = JSON.stringify(cloudRep.canciones || []);
    if (localJson === baseJson && cloudJson !== baseJson) {
      mergedCanciones = [...(cloudRep.canciones || [])];
    } else if (cloudJson === baseJson) {
      mergedCanciones = [...(localRep.canciones || [])];
    } else {
      // Both edited canciones list: keep local order + any newly added cloud IDs
      const localSet = new Set(localRep.canciones || []);
      const baseSet = new Set(baseRep.canciones || []);
      const cloudAdds = (cloudRep.canciones || []).filter(
        (id) => !localSet.has(id) && !baseSet.has(id)
      );
      mergedCanciones = [...(localRep.canciones || []), ...cloudAdds];
    }
  } else {
    const seen = new Set(localRep.canciones || []);
    const extras = (cloudRep.canciones || []).filter((id) => !seen.has(id));
    mergedCanciones = [...(localRep.canciones || []), ...extras];
  }

  return {
    id: localRep.id,
    nombre: pickScalar('nombre'),
    cantante: pickScalar('cantante'),
    canciones: mergedCanciones,
    cantantesCanciones: mergeRecordMap(
      baseRep?.cantantesCanciones,
      localRep.cantantesCanciones,
      cloudRep.cantantesCanciones
    ),
    colores: mergeRecordMap(baseRep?.colores, localRep.colores, cloudRep.colores),
  };
}

function mergeGroupAccess(
  baseAccess: GroupAccessConfig | undefined,
  localAccess: GroupAccessConfig | undefined,
  cloudAccess: GroupAccessConfig | undefined
): GroupAccessConfig | undefined {
  if (!baseAccess && !localAccess && !cloudAccess) return undefined;

  const baseBlockedMap = new Map<string, GroupDeviceEntry>();
  for (const d of baseAccess?.blockedDevices || []) {
    baseBlockedMap.set(d.deviceId.toUpperCase(), d);
  }
  const localBlockedMap = new Map<string, GroupDeviceEntry>();
  for (const d of localAccess?.blockedDevices || []) {
    localBlockedMap.set(d.deviceId.toUpperCase(), d);
  }
  const cloudBlockedMap = new Map<string, GroupDeviceEntry>();
  for (const d of cloudAccess?.blockedDevices || []) {
    cloudBlockedMap.set(d.deviceId.toUpperCase(), d);
  }

  const allBlockedKeys = new Set([
    ...localBlockedMap.keys(),
    ...cloudBlockedMap.keys(),
  ]);
  const blockedDevices: GroupDeviceEntry[] = [];
  for (const key of allBlockedKeys) {
    const inBase = baseBlockedMap.has(key);
    const inLocal = localBlockedMap.get(key);
    const inCloud = cloudBlockedMap.get(key);
    if (inLocal && inCloud) {
      blockedDevices.push(inLocal);
    } else if (inLocal && !inCloud) {
      if (!inBase) blockedDevices.push(inLocal);
    } else if (inCloud && !inLocal) {
      if (!inBase) blockedDevices.push(inCloud);
    }
  }

  const blockedDevSet = new Set(
    blockedDevices.map((d) => d.deviceId.trim().toUpperCase()).filter(Boolean)
  );

  const blockedEmailsSet = new Set(
    [...(cloudAccess?.blockedEmails || []), ...(localAccess?.blockedEmails || [])]
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
  // Respect explicit local unblocks if an email was in base and removed locally
  if (baseAccess && localAccess) {
    const localSet = new Set(
      (localAccess.blockedEmails || []).map((e) => e.trim().toLowerCase())
    );
    for (const be of baseAccess.blockedEmails || []) {
      const clean = be.trim().toLowerCase();
      if (!localSet.has(clean)) {
        blockedEmailsSet.delete(clean);
      }
    }
  }

  const baseApprovedMap = new Map<string, GroupDeviceEntry>();
  for (const d of baseAccess?.approvedDevices || []) {
    baseApprovedMap.set(d.deviceId.toUpperCase(), d);
  }
  const localApprovedMap = new Map<string, GroupDeviceEntry>();
  for (const d of localAccess?.approvedDevices || []) {
    localApprovedMap.set(d.deviceId.toUpperCase(), d);
  }
  const cloudApprovedMap = new Map<string, GroupDeviceEntry>();
  for (const d of cloudAccess?.approvedDevices || []) {
    cloudApprovedMap.set(d.deviceId.toUpperCase(), d);
  }
  const allApprovedKeys = new Set([
    ...localApprovedMap.keys(),
    ...cloudApprovedMap.keys(),
  ]);
  const approvedDevices: GroupDeviceEntry[] = [];
  for (const key of allApprovedKeys) {
    if (blockedDevSet.has(key)) continue;
    const inBase = baseApprovedMap.has(key);
    const inLocal = localApprovedMap.get(key);
    const inCloud = cloudApprovedMap.get(key);
    const candidate =
      inLocal && inCloud
        ? inLocal
        : inLocal && !inCloud
          ? !inBase
            ? inLocal
            : undefined
          : inCloud && !inLocal
            ? !inBase
              ? inCloud
              : undefined
            : undefined;
    if (!candidate) continue;
    const cleanEmail = (candidate.email || '').trim().toLowerCase();
    if (cleanEmail && blockedEmailsSet.has(cleanEmail)) continue;
    approvedDevices.push({ ...candidate, deviceId: key, status: 'approved' });
  }

  const approvedIdSet = new Set(approvedDevices.map((d) => d.deviceId.toUpperCase()));
  const baseRejectedMap = new Map<string, GroupDeviceEntry>();
  for (const d of baseAccess?.rejectedDevices || []) {
    baseRejectedMap.set(d.deviceId.toUpperCase(), d);
  }
  const localRejectedMap = new Map<string, GroupDeviceEntry>();
  for (const d of localAccess?.rejectedDevices || []) {
    localRejectedMap.set(d.deviceId.toUpperCase(), d);
  }
  const cloudRejectedMap = new Map<string, GroupDeviceEntry>();
  for (const d of cloudAccess?.rejectedDevices || []) {
    cloudRejectedMap.set(d.deviceId.toUpperCase(), d);
  }
  const allRejectedKeys = new Set([
    ...localRejectedMap.keys(),
    ...cloudRejectedMap.keys(),
  ]);
  const rejectedDevices: GroupDeviceEntry[] = [];
  for (const key of allRejectedKeys) {
    if (blockedDevSet.has(key) || approvedIdSet.has(key)) continue;
    const inBase = baseRejectedMap.has(key);
    const inLocal = localRejectedMap.get(key);
    const inCloud = cloudRejectedMap.get(key);
    const candidate =
      inLocal && inCloud
        ? inLocal
        : inLocal && !inCloud
          ? !inBase
            ? inLocal
            : undefined
          : inCloud && !inLocal
            ? !inBase
              ? inCloud
              : undefined
            : undefined;
    if (!candidate) continue;
    rejectedDevices.push({ ...candidate, deviceId: key, status: 'pending' });
  }

  const joinedMap = new Map<string, GroupDeviceEntry>();
  for (const d of [...(cloudAccess?.joinedDevices || []), ...(localAccess?.joinedDevices || [])]) {
    if (!d?.deviceId) continue;
    const normId = d.deviceId.trim().toUpperCase();
    if (!normId || blockedDevSet.has(normId)) continue;
    const cleanEmail = (d.email || '').trim().toLowerCase();
    if (cleanEmail && blockedEmailsSet.has(cleanEmail)) continue;
    const existing = joinedMap.get(normId);
    if (!existing) {
      joinedMap.set(normId, { ...d, deviceId: normId });
    } else {
      const earliestJoined =
        existing.joinedAt && d.joinedAt && existing.joinedAt < d.joinedAt
          ? existing.joinedAt
          : d.joinedAt || existing.joinedAt;
      const latestSeen =
        existing.lastSeenAt && d.lastSeenAt && existing.lastSeenAt > d.lastSeenAt
          ? existing.lastSeenAt
          : d.lastSeenAt || existing.lastSeenAt;
      joinedMap.set(normId, {
        ...existing,
        ...d,
        deviceId: normId,
        name:
          latestSeen === d.lastSeenAt && d.name && d.name !== 'Integrante'
            ? d.name
            : existing.name !== 'Integrante'
              ? existing.name
              : d.name,
        joinedAt: earliestJoined,
        lastSeenAt: latestSeen,
      });
    }
  }

  const resolvedOwnerUid = localAccess?.ownerUid || cloudAccess?.ownerUid;
  const resolvedOwnerEmail =
    localAccess?.ownerEmail || cloudAccess?.ownerEmail || baseAccess?.ownerEmail;
  const resolvedAttendanceFolderId =
    localAccess?.attendanceFolderId ||
    cloudAccess?.attendanceFolderId ||
    baseAccess?.attendanceFolderId;
  const resolvedAccessLogFileId =
    localAccess?.accessLogFileId ||
    cloudAccess?.accessLogFileId ||
    baseAccess?.accessLogFileId;

  return {
    ...(resolvedOwnerUid ? { ownerUid: resolvedOwnerUid } : {}),
    ...(resolvedOwnerEmail ? { ownerEmail: resolvedOwnerEmail } : {}),
    ...(resolvedAttendanceFolderId ? { attendanceFolderId: resolvedAttendanceFolderId } : {}),
    ...(resolvedAccessLogFileId ? { accessLogFileId: resolvedAccessLogFileId } : {}),
    restrictedToMembers: Boolean(
      localAccess?.restrictedToMembers ?? cloudAccess?.restrictedToMembers
    ),
    members:
      (localAccess?.members?.length ?? 0) >= (cloudAccess?.members?.length ?? 0)
        ? localAccess?.members || []
        : cloudAccess?.members || [],
    blockedEmails: Array.from(blockedEmailsSet),
    ...(approvedDevices.length > 0 ? { approvedDevices } : {}),
    ...(rejectedDevices.length > 0 ? { rejectedDevices } : {}),
    joinedDevices: Array.from(joinedMap.values()),
    blockedDevices,
  };
}

function getTrashEntryKey(item: AtrilDeletedSongBackup): string {
  return `${String(item.id)}::${item.deletedAt || ''}`;
}

function serializeTrashItem(item: AtrilDeletedSongBackup): string {
  return JSON.stringify({
    song: serializeSongContent(item),
    deletedAt: item.deletedAt || '',
  });
}

function mergeTrash(
  baseTrash: AtrilDeletedSongBackup[] | undefined,
  localTrash: AtrilDeletedSongBackup[] | undefined,
  cloudTrash: AtrilDeletedSongBackup[] | undefined
): AtrilDeletedSongBackup[] {
  const baseMap = new Map<string, AtrilDeletedSongBackup>(
    (baseTrash || []).map((item) => [getTrashEntryKey(item), item])
  );
  const localMap = new Map<string, AtrilDeletedSongBackup>(
    (localTrash || []).map((item) => [getTrashEntryKey(item), item])
  );
  const cloudMap = new Map<string, AtrilDeletedSongBackup>(
    (cloudTrash || []).map((item) => [getTrashEntryKey(item), item])
  );

  const orderedKeys: string[] = [];
  const seen = new Set<string>();
  const pushKey = (k: string) => {
    if (!seen.has(k)) {
      seen.add(k);
      orderedKeys.push(k);
    }
  };
  for (const item of localTrash || []) pushKey(getTrashEntryKey(item));
  for (const item of cloudTrash || []) pushKey(getTrashEntryKey(item));

  const merged: AtrilDeletedSongBackup[] = [];
  for (const key of orderedKeys) {
    const bItem = baseMap.get(key);
    const lItem = localMap.get(key);
    const cItem = cloudMap.get(key);

    if (lItem && cItem) {
      merged.push(lItem);
    } else if (lItem && !cItem) {
      if (!bItem) {
        merged.push(lItem);
      }
    } else if (cItem && !lItem) {
      if (!bItem) {
        merged.push(cItem);
      }
    }
  }
  return merged;
}

export function areSnapshotsEqual(
  a: AtrilRepertoireSnapshot | undefined,
  b: AtrilRepertoireSnapshot | undefined
): boolean {
  if (!a || !b) return false;
  if (a.songs.length !== b.songs.length) return false;
  for (let i = 0; i < a.songs.length; i++) {
    if (serializeSongContent(a.songs[i]) !== serializeSongContent(b.songs[i])) {
      return false;
    }
  }
  const repKeysA = Object.keys(a.repertorios).sort();
  const repKeysB = Object.keys(b.repertorios).sort();
  if (JSON.stringify(repKeysA) !== JSON.stringify(repKeysB)) return false;
  for (const k of repKeysA) {
    if (serializeRepertoire(a.repertorios[k]) !== serializeRepertoire(b.repertorios[k])) {
      return false;
    }
  }
  if (JSON.stringify(a.ritmosOrder) !== JSON.stringify(b.ritmosOrder)) return false;
  if (JSON.stringify(a.groupAccess || null) !== JSON.stringify(b.groupAccess || null)) {
    return false;
  }
  const trashA = a.trash || [];
  const trashB = b.trash || [];
  if (trashA.length !== trashB.length) return false;
  for (let i = 0; i < trashA.length; i++) {
    if (serializeTrashItem(trashA[i]) !== serializeTrashItem(trashB[i])) {
      return false;
    }
  }
  return true;
}

/**
 * Reconciles changes made locally in the app (`local`) with changes edited directly
 * in the Google Spreadsheet (`cloud`) relative to the last synced baseline (`base`).
 * Both sources are equalized into a single merged snapshot and flagged if cloud needs updating.
 */
export function reconcileAtrilSnapshots(params: {
  base?: AtrilRepertoireSnapshot;
  local: AtrilRepertoireSnapshot;
  cloud: AtrilRepertoireSnapshot;
  hasLocalPendingChanges: boolean;
}): {
  merged: AtrilRepertoireSnapshot;
  needsCloudPush: boolean;
} {
  const { base, local, cloud, hasLocalPendingChanges } = params;

  // No unpushed app changes: Google Sheet edits win cleanly, while preserving any locally discovered joinedDevices or ownerUid
  if (!hasLocalPendingChanges) {
    const preservedGroupAccess = mergeGroupAccess(
      base?.groupAccess,
      local.groupAccess,
      cloud.groupAccess
    );
    const mergedClean: AtrilRepertoireSnapshot = preservedGroupAccess
      ? { ...cloud, groupAccess: preservedGroupAccess }
      : cloud;
    return {
      merged: mergedClean,
      needsCloudPush: !areSnapshotsEqual(mergedClean, cloud),
    };
  }

  // Reconcile Songs
  const baseMap = new Map<string, Song>((base?.songs || []).map((s) => [String(s.id), s]));
  const localMap = new Map<string, Song>(local.songs.map((s) => [String(s.id), s]));
  const cloudMap = new Map<string, Song>(cloud.songs.map((s) => [String(s.id), s]));

  const orderedIds: string[] = [];
  const seenIds = new Set<string>();
  const pushId = (id: string) => {
    if (!seenIds.has(id)) {
      seenIds.add(id);
      orderedIds.push(id);
    }
  };
  for (const s of local.songs) pushId(String(s.id));
  for (const s of cloud.songs) pushId(String(s.id));

  const mergedSongs: Song[] = [];
  for (const id of orderedIds) {
    const bSong = baseMap.get(id);
    const lSong = localMap.get(id);
    const cSong = cloudMap.get(id);

    if (lSong && cSong) {
      const lSer = serializeSongContent(lSong);
      const cSer = serializeSongContent(cSong);
      if (lSer === cSer) {
        mergedSongs.push(lSong);
      } else if (bSong) {
        const bSer = serializeSongContent(bSong);
        if (lSer === bSer) mergedSongs.push(cSong);
        else if (cSer === bSer) mergedSongs.push(lSong);
        else mergedSongs.push(mergeSongs(bSong, lSong, cSong));
      } else {
        mergedSongs.push(mergeSongs(undefined, lSong, cSong));
      }
    } else if (lSong && !cSong) {
      // Exists only in local: keep if newly added (not in base) OR modified locally after base
      if (!bSong || serializeSongContent(lSong) !== serializeSongContent(bSong)) {
        mergedSongs.push(lSong);
      }
      // Otherwise: it was in base and deleted in cloud while unchanged locally -> honor cloud deletion
    } else if (cSong && !lSong) {
      // Exists only in cloud: keep if newly added in sheet (not in base) OR modified in sheet after base
      if (!bSong || serializeSongContent(cSong) !== serializeSongContent(bSong)) {
        mergedSongs.push(cSong);
      }
      // Otherwise: it was deleted locally while unchanged in cloud -> honor local deletion
    }
  }

  mergedSongs.sort((a, b) => (a.orden || 0) - (b.orden || 0));

  // Reconcile Repertorios
  const allRepKeys = new Set([
    ...Object.keys(local.repertorios || {}),
    ...Object.keys(cloud.repertorios || {}),
  ]);
  const mergedRepertorios: RepertoriosMap = {};
  for (const key of allRepKeys) {
    const bRep = base?.repertorios?.[key];
    const lRep = local.repertorios?.[key];
    const cRep = cloud.repertorios?.[key];

    if (lRep && cRep) {
      if (serializeRepertoire(lRep) === serializeRepertoire(cRep)) {
        mergedRepertorios[key] = lRep;
      } else if (bRep) {
        const bSer = serializeRepertoire(bRep);
        if (serializeRepertoire(lRep) === bSer) mergedRepertorios[key] = cRep;
        else if (serializeRepertoire(cRep) === bSer) mergedRepertorios[key] = lRep;
        else mergedRepertorios[key] = mergeRepertoireItem(bRep, lRep, cRep);
      } else {
        mergedRepertorios[key] = mergeRepertoireItem(undefined, lRep, cRep);
      }
    } else if (lRep && !cRep) {
      if (!bRep || serializeRepertoire(lRep) !== serializeRepertoire(bRep)) {
        mergedRepertorios[key] = lRep;
      }
    } else if (cRep && !lRep) {
      if (!bRep || serializeRepertoire(cRep) !== serializeRepertoire(bRep)) {
        mergedRepertorios[key] = cRep;
      }
    }
  }

  // Reconcile ritmosOrder
  const baseRitmos = JSON.stringify(base?.ritmosOrder || []);
  const localRitmos = JSON.stringify(local.ritmosOrder || []);
  const cloudRitmos = JSON.stringify(cloud.ritmosOrder || []);
  let mergedRitmos: string[];
  if (base && localRitmos === baseRitmos && cloudRitmos !== baseRitmos) {
    mergedRitmos = [...cloud.ritmosOrder];
  } else {
    const seen = new Set(local.ritmosOrder);
    mergedRitmos = [
      ...local.ritmosOrder,
      ...cloud.ritmosOrder.filter((r) => !seen.has(r)),
    ];
  }

  const mergedGroupAccess = mergeGroupAccess(
    base?.groupAccess,
    local.groupAccess,
    cloud.groupAccess
  );

  const mergedTrash = mergeTrash(base?.trash, local.trash, cloud.trash);

  const merged: AtrilRepertoireSnapshot = {
    songs: mergedSongs,
    repertorios: mergedRepertorios,
    ritmosOrder: mergedRitmos,
    ...(mergedGroupAccess ? { groupAccess: mergedGroupAccess } : {}),
    ...(mergedTrash.length > 0 ? { trash: mergedTrash } : {}),
  };

  return {
    merged,
    needsCloudPush: !areSnapshotsEqual(merged, cloud),
  };
}
