# Security Specification — Atril Firestore Rules

## 1. Data Invariants
1. **Master Source of Truth**:
   - Personal workspaces (`/users/{userId}/personal_state/*`, `/users/{userId}/songs/*`, `/users/{userId}/repertoires/*`) belong exclusively to the verified user whose `uid` matches `{userId}` and whose parent `/users/{userId}` document exists with `uid == request.auth.uid`.
   - Group workspaces (`/groups/{groupId}`, `/groups/{groupId}/songs/*`, `/groups/{groupId}/repertoires/*`) belong to the verified owner whose `uid == ownerUid` on `/groups/{groupId}`.
2. **Blacklist Enforcement (Pillar 1 + Zero-Trust Access)**:
   - A blacklisted device (`/groups/{groupId}/blocked/{deviceId}`) or blocked UID (`/groups/{groupId}/blocked_uids/{uid}`) CANNOT register as active or overwrite its `status` back to `'active'` in `/groups/{groupId}/devices/{deviceId}`, and CANNOT `get` `/groups/{groupId}` or its songs/repertoires as a read-only member.
   - Only the group owner (`get(/databases/$(database)/documents/groups/$(groupId)).data.ownerUid == request.auth.uid`) can block, unblock, or delete device/member/blacklist documents.
3. **PII Isolation (Pillar 6)**:
   - User emails live ONLY in `/users/{userId}` (owner-only `get`, zero `list`) and `/groups/{groupId}/members/{memberUid}` (strictly readable only by that member or the group owner). Root `/groups/{groupId}` and `/groups/{groupId}/devices/{deviceId}` NEVER contain email addresses.
4. **Immutable Ownership & Temporal Integrity (Pillars 2, 12, 13)**:
   - `ownerUid`, `groupOwnerUid`, `memberUid`, `id`, and `createdAt` are immutable after creation.
   - `createdAt` on `create` and `updatedAt` on both `create` and `update` MUST equal `request.time`.
5. **Volumetric & Schema Strictness (Pillars 2, 3, 5)**:
   - Every document enforces strict `hasAll` + `hasOnly` key allowlisting, valid ID regex (`^[a-zA-Z0-9_\-]+$`), string `.size()` ceilings (songs `letraConAcordes <= 20000`, arrays `ritmosOrder <= 60`, `canciones <= 400`), and NO `JSON.stringify` blobs.
6. **Verified Identity Gate & Secure Queries**:
   - Every authenticated read/write requires `request.auth != null && request.auth.token.email_verified == true`.
   - Every `allow list` validates `resource.data` directly without `get()`/`exists()` calls (preventing query scraping and O(n) cost explosions).
7. **Zero-PII Drive Group Presence (`/group_presence/{groupId}/devices/{deviceId}`)**:
   - Stores only `groupId`, `deviceId`, `name`, `status` (`'ACTIVE' | 'BLOCKED'`), `joinedAt`, `lastSeenAt`, `updatedAt` (no email or PII).
   - Scoped to valid Google Drive `groupId` (20..128 chars matching `^[a-zA-Z0-9_\-]+$`) and `deviceId` (1..64 chars).
   - `joinedAt` is immutable after creation (`joinedAt == request.time` on `create`), `lastSeenAt` and `updatedAt` must equal `request.time`, deletes are denied (`allow delete: if false`), and `allow list` validates `resource.data.groupId == groupId`.
8. **Zero-PII Drive Shared Group Mirror (`/shared_groups/{groupId}/{meta|songs|repertoires}`)**:
   - Mirrors shared Drive group contents and deletion status without any PII (`ownerEmail`, `members`, `blockedEmails` are strictly excluded via `hasAll` + `hasOnly`).
   - Scoped to valid Google Drive `groupId` (20..128 chars matching `^[a-zA-Z0-9_\-]+$`), enforcing strict field bounds (`letraConAcordes <= 20000`, `songIds <= 500`, `repertoireIds <= 100`, `blockedDeviceIds <= 200`), `updatedAt == request.time`, and `allow delete: if false` (group deletion uses immutable terminal `status == 'DELETED'` on `meta/main`).

## 2. The "Dirty Dozen" Attack Payloads
1. **Unverified Email Spoof**: `{ auth: { uid: 'attacker', token: { email_verified: false } } }` writing to `/users/attacker` -> **PERMISSION_DENIED**.
2. **Shadow / Ghost Field Injection**: Creating `/users/u1` with valid fields plus `{ isAdmin: true, role: 'superadmin' }` -> **PERMISSION_DENIED** (`hasOnly` rejects unknown keys).
3. **Cross-Owner Personal Read/Write**: Signed-in `u2` attempting `get` or `set` on `/users/u1/songs/1` -> **PERMISSION_DENIED**.
4. **Identity Spoofing on Song Creation**: Signed-in `u2` creating `/groups/g1/songs/s1` with `{ ownerUid: 'u1', ... }` -> **PERMISSION_DENIED**.
5. **Orphaned Personal Subresource**: Creating `/users/u1/songs/s1` when parent `/users/u1` does not exist -> **PERMISSION_DENIED** (Master Gate `exists()` fails).
6. **ID Poisoning Attack**: Writing to `/groups/${'A'.repeat(200)}/songs/1` or `/groups/bad$id/songs/1` -> **PERMISSION_DENIED** (`isValidId` rejects length > 128 and invalid chars).
7. **Denial-of-Wallet Oversized Lyrics / Array**: Writing a song with `letraConAcordes` of 50,000 chars or `ritmosOrder` with 100 entries -> **PERMISSION_DENIED** (`size()` bounds fail).
8. **Blacklist Bypass / Self-Unblock**: Blocked member updating `/groups/g1/devices/DEV1` from `{ status: 'blocked' }` back to `{ status: 'active' }` -> **PERMISSION_DENIED** (terminal state + `isDeviceBlocked` + `affectedKeys` gate).
9. **Member Escalating to Group Owner**: Member updating `/groups/g1` `affectedKeys: ['ownerUid']` or `['restrictedToMembers']` -> **PERMISSION_DENIED**.
10. **PII Scraping Attack**: Non-owner signed-in user calling `get` or `list` on `/groups/g1/members/{otherUid}` or `list` on `/users` -> **PERMISSION_DENIED**.
11. **Timestamp Forgery**: Creating a song with client-backdated `createdAt: '2020-01-01T00:00:00Z'` instead of `request.time` -> **PERMISSION_DENIED**.
12. **Type Poisoning on Whitelisted Update Field**: Updating `/groups/g1/devices/DEV1` `{ name: 12345 }` or `{ name: 'X'.repeat(300) }` -> **PERMISSION_DENIED** (`isValidGroupDeviceDoc(incoming())` wraps update).
