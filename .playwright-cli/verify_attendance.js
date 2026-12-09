async (page) => {
  const GROUP_OLD_ID = '1GrpBandaVivaTest000111222333AbCd';
  const GROUP_NEW_ID = '1GrpBandaVivaRegen99988877766XyZ';
  const SHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz_123456';

  const DIRECTOR_EMAIL = 'director@banda.com';
  const DIRECTOR_DEV_ID = 'DEV-DIRECTOR-1';
  const DIRECTOR_CODE = 'ATR-UFW4-KQL3';

  const GUEST_EMAIL = 'invitado@banda.com';
  const GUEST_DEV_ID = 'DEV-GUEST-99';
  const GUEST_CODE = 'ATR-NQVE-XWTG';

  // Stateful mock backend shared across Director & Guest checks
  const driveFiles = {
    [GROUP_OLD_ID]: {
      id: GROUP_OLD_ID,
      trashed: false,
      permissions: [{ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }],
      payload: {
        format: 'atril-json-v1',
        type: 'group',
        id: GROUP_OLD_ID,
        name: 'Grupo: BANDA TEST.json',
        updatedAt: '2026-12-08T08:00:00.000Z',
        blockedDevices: [],
        groupAccess: {
          ownerEmail: DIRECTOR_EMAIL,
          restrictedToMembers: false,
          members: [],
          blockedEmails: [],
          joinedDevices: [],
          blockedDevices: [],
        },
        songs: [
          {
            id: '1',
            orden: 1,
            titulo: 'CARNAVAL DE ORURO',
            tonoOriginal: 'Am',
            modalidad: 'MENOR',
            genero: 'FOLCLORE',
            ritmo: 'CUMBIA',
            letraConAcordes: 'Am     G     Am\nViva mi tierra querida',
            tonosCantantes: {},
          },
        ],
        repertorios: {
          rep1: {
            id: 'rep1',
            nombre: 'ENSAYO HOY',
            cantante: '',
            canciones: ['1'],
            cantantesCanciones: {},
            colores: {},
          },
        },
        ritmosOrder: ['CUMBIA'],
      },
    },
  };

  const sheetRows = [['Marca temporal', 'Dispositivo', 'Nombre', 'Grupo']];
  const consoleErrors = [];
  const pageErrors = [];
  const networkLog = {
    appsScriptGroupCalls: [],
    guestDrivePatchCalls: [],
    sheetsApiCalls: [],
    formSubmitCalls: [],
    driveApiTsCalls: [],
  };
  let activeActor = 'director';

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err));
  });

  await page.addInitScript(() => {
    window.process = window.process || {};
    window.process.env = window.process.env || {};
    window.process.env.VITE_GOOGLE_API_KEY = 'PW_TEST_API_KEY';
  });

  // Intercept all external calls cleanly
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method().toUpperCase();

    if (url.startsWith('http://localhost:3000/') || url.startsWith('ws://') || url.startsWith('data:') || url.startsWith('blob:')) {
      return route.continue();
    }

    if (url.includes('_ts=') && (url.includes('googleapis.com') || url.includes('sheets.googleapis.com'))) {
      networkLog.driveApiTsCalls.push(url);
    }

    // Apps Script (license-only)
    if (url.includes('script.google.com')) {
      const postData = req.postData() || '';
      if (url.includes('Group') || url.includes('Join') || postData.includes('Group') || postData.includes('Join')) {
        networkLog.appsScriptGroupCalls.push({ method, url, postData });
      }
      if (url.includes('action=getConfig')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, supportPhone: '+591 75544332' }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ authorized: true, status: 'USADO' }),
      });
    }

    // Google Form submission
    if (url.includes('docs.google.com/forms/') && url.includes('/formResponse')) {
      const postData = req.postData() || '';
      networkLog.formSubmitCalls.push({ method, url, postData });
      const params = new URLSearchParams(postData);
      const devId = params.get('entry.111111') || '';
      const name = params.get('entry.222222') || '';
      const grpId = params.get('entry.333333') || '';
      if (devId) {
        sheetRows.push([new Date().toISOString(), devId, name, grpId]);
      }
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<html>OK</html>' });
    }

    // Google Sheets v4 public values read
    if (url.includes('sheets.googleapis.com/v4/spreadsheets/')) {
      networkLog.sheetsApiCalls.push({ method, url });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ range: 'A1:Z1000', values: sheetRows }),
      });
    }

    // Google Drive upload API
    if (url.includes('googleapis.com/upload/drive/v3/files')) {
      if (activeActor === 'guest' && method === 'PATCH') {
        networkLog.guestDrivePatchCalls.push({ method, url });
      }
      if (method === 'POST') {
        const body = req.postData() || '';
        const jsonPartMatch = body.match(/\{"format":"atril-json-v1"[\s\S]*\}(?=\r\n--)/);
        const parsedPayload = jsonPartMatch
          ? JSON.parse(jsonPartMatch[0])
          : JSON.parse(JSON.stringify(driveFiles[GROUP_OLD_ID].payload));
        parsedPayload.id = GROUP_NEW_ID;
        driveFiles[GROUP_NEW_ID] = {
          id: GROUP_NEW_ID,
          trashed: false,
          permissions: [{ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }],
          payload: parsedPayload,
        };
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: GROUP_NEW_ID,
            name: parsedPayload.name || 'Grupo: BANDA TEST.json',
            webViewLink: `https://drive.google.com/file/d/${GROUP_NEW_ID}/view`,
          }),
        });
      }
      if (method === 'PATCH') {
        const m = url.match(/\/upload\/drive\/v3\/files\/([^?]+)/);
        const fid = m ? decodeURIComponent(m[1]) : '';
        const body = req.postData() || '{}';
        if (driveFiles[fid]) {
          driveFiles[fid].payload = JSON.parse(body);
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: fid, name: driveFiles[fid]?.payload?.name || 'Grupo.json' }),
        });
      }
    }

    // Google Drive metadata / media / permissions / list
    if (url.includes('googleapis.com/drive/v3/files')) {
      // List query
      if (method === 'GET' && /\/drive\/v3\/files\?/.test(url)) {
        const activeGroups = Object.values(driveFiles)
          .filter((f) => !f.trashed && f.payload.type === 'group')
          .map((f) => ({
            id: f.id,
            name: f.payload.name,
            webViewLink: `https://drive.google.com/file/d/${f.id}/view`,
            trashed: f.trashed,
            appProperties: { atrilType: 'group', atrilFormat: 'json-v1' },
          }));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ files: activeGroups }),
        });
      }

      // Permissions GET/POST
      const permMatch = url.match(/\/drive\/v3\/files\/([^/?]+)\/permissions/);
      if (permMatch) {
        const fid = decodeURIComponent(permMatch[1]);
        if (!driveFiles[fid]) return route.fulfill({ status: 404, body: 'Not Found' });
        if (method === 'GET') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ permissions: driveFiles[fid].permissions }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }),
        });
      }

      // Single file GET / PATCH
      const fileMatch = url.match(/\/drive\/v3\/files\/([^/?]+)/);
      if (fileMatch) {
        const fid = decodeURIComponent(fileMatch[1]);
        const f = driveFiles[fid];
        if (!f) return route.fulfill({ status: 404, body: JSON.stringify({ error: { code: 404 } }) });

        if (method === 'PATCH') {
          const patch = JSON.parse(req.postData() || '{}');
          if (patch.trashed === true) f.trashed = true;
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ id: fid, trashed: f.trashed }),
          });
        }

        if (url.includes('alt=media')) {
          if (f.trashed) {
            return route.fulfill({ status: 404, body: JSON.stringify({ error: { code: 404 } }) });
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(f.payload),
          });
        }

        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: f.id,
            name: f.payload.name,
            trashed: f.trashed,
            mimeType: 'application/json',
            webViewLink: `https://drive.google.com/file/d/${f.id}/view`,
            appProperties: { atrilType: 'group', atrilFormat: 'json-v1' },
          }),
        });
      }
    }

    // Default fulfill non-local fonts/styles quickly or abort third-party analytics
    if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
      return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    }
    if (url.includes('accounts.google.com')) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    }
    return route.fulfill({ status: 200, body: '{}' });
  });

  async function seedActorState(actor) {
    activeActor = actor;
    await page.goto('http://localhost:3000/__seed_blank__', { waitUntil: 'domcontentloaded' });
    await page.evaluate(
      async ({ actorMode, dirEmail, dirDevId, dirCode, gstEmail, gstDevId, gstCode, oldId, oldPayload }) => {
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch {}
        await new Promise((resolve) => {
          const req = indexedDB.deleteDatabase('acordecloud_device_db');
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
        });

        const futureExp = Date.now() + 3600_000;
        if (actorMode === 'director') {
          localStorage.setItem('acordecloud_device_id_v1', dirDevId);
          localStorage.setItem('acordecloud_request_code_v1', dirCode);
          localStorage.setItem(
            'acordecloud_activation_v1',
            JSON.stringify({
              activated: true,
              email: dirEmail,
              deviceId: dirDevId,
              requestCode: dirCode,
              codigo: dirCode,
              activatedAt: '2026-12-08T08:00:00.000Z',
            })
          );
          localStorage.setItem('atril_bound_account_v1', dirEmail);
          localStorage.setItem(
            'atril_gis_auth_user_v1',
            JSON.stringify({
              uid: 'uid-dir-1',
              email: dirEmail,
              displayName: 'Director Banda',
              photoURL: null,
            })
          );
          localStorage.setItem(
            'atril_drive_session_token_v1',
            JSON.stringify({ token: 'tok-director-valid', email: dirEmail, expiresAt: futureExp })
          );
          localStorage.setItem('atril_drive_linked', 'true');
          localStorage.setItem('atril_drive_user_email', dirEmail);
          localStorage.setItem('atril_member_name_v1', 'Director Banda');
          localStorage.setItem(
            'atril_owned_groups_cache_v1',
            JSON.stringify([
              { id: oldId, name: 'BANDA TEST', webViewLink: `https://drive.google.com/file/d/${oldId}/view` },
            ])
          );
          localStorage.setItem(
            `atril_group_cache_v1_${oldId}`,
            JSON.stringify({
              title: 'BANDA TEST',
              spreadsheetId: oldId,
              spreadsheetUrl: `https://drive.google.com/file/d/${oldId}/view`,
              isPublicReadOnly: true,
              snapshot: {
                songs: oldPayload.songs,
                repertorios: oldPayload.repertorios,
                ritmosOrder: oldPayload.ritmosOrder,
                groupAccess: oldPayload.groupAccess,
              },
              syncedSnapshot: {
                songs: oldPayload.songs,
                repertorios: oldPayload.repertorios,
                ritmosOrder: oldPayload.ritmosOrder,
                groupAccess: oldPayload.groupAccess,
              },
              updatedAt: '2026-12-08T08:00:00.000Z',
              lastSyncedAt: '2026-12-08T08:00:00.000Z',
              pendingSync: false,
            })
          );
        } else {
          localStorage.setItem('acordecloud_device_id_v1', gstDevId);
          localStorage.setItem('acordecloud_request_code_v1', gstCode);
          localStorage.setItem(
            'acordecloud_activation_v1',
            JSON.stringify({
              activated: true,
              email: gstEmail,
              deviceId: gstDevId,
              requestCode: gstCode,
              codigo: gstCode,
              activatedAt: '2026-12-08T08:00:00.000Z',
            })
          );
          localStorage.setItem('atril_bound_account_v1', gstEmail);
          localStorage.setItem(
            'atril_gis_auth_user_v1',
            JSON.stringify({
              uid: 'uid-guest-99',
              email: gstEmail,
              displayName: 'Carlos Perez',
              photoURL: null,
            })
          );
          localStorage.setItem('atril_member_name_v1', 'Carlos Perez');
        }
      },
      {
        actorMode: actor,
        dirEmail: DIRECTOR_EMAIL,
        dirDevId: DIRECTOR_DEV_ID,
        dirCode: DIRECTOR_CODE,
        gstEmail: GUEST_EMAIL,
        gstDevId: GUEST_DEV_ID,
        gstCode: GUEST_CODE,
        oldId: GROUP_OLD_ID,
        oldPayload: driveFiles[GROUP_OLD_ID].payload,
      }
    );
  }

  // --- PHASE A: Director sets up Attendance Mailbox ---
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedActorState('director');
  await page.goto('http://localhost:3000/', { waitUntil: 'networkidle' });

  // Open existing group BANDA TEST from Hub
  await page.getByText('BANDA TEST', { exact: false }).first().waitFor({ timeout: 10000 });
  await page.getByText('BANDA TEST', { exact: false }).first().click();

  // Wait for Share button & click Compartir
  await page.getByRole('button', { name: /Compartir/i }).first().waitFor({ timeout: 10000 });
  const mainTextDirector = await page.evaluate(() => document.body.innerText);
  const devCodeVisibleMain = /DEV-[A-Z0-9_-]{3,}/i.test(mainTextDirector);
  await page.getByRole('button', { name: /Compartir/i }).first().click();

  await page.getByTestId('share-attendance-mailbox-section').waitFor({ timeout: 8000 });
  const initialInviteUrl = await page.getByLabel('Enlace de invitación al grupo').inputValue();

  // Expand Configurar buzón
  await page.getByRole('button', { name: /Configurar buzón/i }).click();
  await page.locator('#attendance-form-url').fill(
    'https://docs.google.com/forms/d/e/1FAIpQLSdTestForm123/viewform?usp=pp_url&entry.111111=DEV-EJEMPLO&entry.222222=Nombre&entry.333333=GrupoID'
  );
  const autoEntryDev = await page.locator('#attendance-entry-device').inputValue();
  const autoEntryName = await page.locator('#attendance-entry-name').inputValue();
  const autoEntryGroup = await page.locator('#attendance-entry-group').inputValue();
  await page.locator('#attendance-sheet-id').fill(
    `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?usp=sharing`
  );
  await page.getByRole('button', { name: /Guardar buzón/i }).click();
  await page.getByRole('button', { name: /Guardar buzón/i }).waitFor({ timeout: 8000 });
  await page.getByRole('button', { name: /Quitar buzón/i }).waitFor({ timeout: 3000 });
  await page.getByText('Buzón de asistencia guardado en el archivo del grupo.', { exact: false }).waitFor({ timeout: 8000 });
  await page.screenshot({ path: '.playwright-cli/director-mailbox.png' });

  const savedMailboxInDrive = driveFiles[GROUP_OLD_ID].payload.groupAccess;

  // --- PHASE B: Guest opens ?g= link on Mobile (390x844) ---
  await page.setViewportSize({ width: 390, height: 844 });
  await seedActorState('guest');
  const guestUrl = initialInviteUrl.replace(/^\.\//, 'http://localhost:3000/');
  await page.goto(guestUrl, { waitUntil: 'networkidle' });

  // Wait for group song & background form submission
  await page.getByText('ENSAYO HOY', { exact: false }).first().waitFor({ timeout: 12000 });
  await page.waitForTimeout(800);
  const guestOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  const guestBodyText = await page.evaluate(() => document.body.innerText);
  const devCodeVisibleGuest = /DEV-[A-Z0-9_-]{3,}/i.test(guestBodyText);
  await page.screenshot({ path: '.playwright-cli/guest-mobile.png' });

  // --- PHASE C: Director reads Public Sheet & 1-click Veto (1280x800) ---
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedActorState('director');
  await page.goto('http://localhost:3000/', { waitUntil: 'networkidle' });
  await page.getByText('BANDA TEST', { exact: false }).first().waitFor({ timeout: 10000 });
  await page.getByText('BANDA TEST', { exact: false }).first().click();
  await page.getByRole('button', { name: /Compartir/i }).first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /Compartir/i }).first().click();

  await page.getByTestId('share-joined-members-section').getByText('Carlos Perez').waitFor({ timeout: 10000 });
  const blacklistInputsCount = await page.getByTestId('share-blacklist-section').locator('input, textarea').count();
  const modalBodyTextBeforeVeto = await page.evaluate(() => document.body.innerText);
  const devCodeVisibleModal = /DEV-[A-Z0-9_-]{3,}/i.test(modalBodyTextBeforeVeto);

  await page.getByTestId('share-joined-members-section').getByRole('button', { name: /Vetar/i }).click();
  await page.getByTestId('share-blacklist-section').getByText('Carlos Perez').waitFor({ timeout: 8000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: '.playwright-cli/director-veto.png' });

  // --- PHASE D: Vetoed Guest opens link -> Blocked ---
  await page.setViewportSize({ width: 390, height: 844 });
  await seedActorState('guest');
  await page.goto(guestUrl, { waitUntil: 'networkidle' });
  await page.getByText(/vetado|bloqueado/i).first().waitFor({ timeout: 10000 });
  const vetoNoticeText = await page.evaluate(() => document.body.innerText);
  await page.screenshot({ path: '.playwright-cli/guest-revoked.png' });

  // --- PHASE E: Director clicks Regenerar enlace -> Old link fails ---
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedActorState('director');
  await page.goto('http://localhost:3000/', { waitUntil: 'networkidle' });
  await page.getByText('BANDA TEST', { exact: false }).first().waitFor({ timeout: 10000 });
  await page.getByText('BANDA TEST', { exact: false }).first().click();
  await page.getByRole('button', { name: /Compartir/i }).first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /Compartir/i }).first().click();
  await page.getByRole('button', { name: /Regenerar enlace/i }).click();
  await page.getByText('Nuevo enlace generado.', { exact: false }).waitFor({ timeout: 10000 });
  const regeneratedInviteUrl = await page.getByLabel('Enlace de invitación al grupo').inputValue();
  const oldTrashedFlag = driveFiles[GROUP_OLD_ID].trashed;

  // Test old link as Guest -> evicted immediately
  await page.setViewportSize({ width: 390, height: 844 });
  await seedActorState('guest');
  await page.goto(guestUrl, { waitUntil: 'networkidle' });
  await page.getByText(/eliminó este grupo/i).first().waitFor({ timeout: 10000 });
  const deletedNoticeSeen = await page.getByText(/eliminó este grupo/i).first().isVisible();

  const summary = {
    autoEntryDev,
    autoEntryName,
    autoEntryGroup,
    savedMailboxInDrive: Boolean(savedMailboxInDrive?.attendanceFormUrl && savedMailboxInDrive?.attendanceSheetId),
    initialInviteUrlChangedOnRegen: regeneratedInviteUrl !== initialInviteUrl,
    oldTrashedFlag,
    deletedNoticeSeen,
    vetoBlocked: /vetado/i.test(vetoNoticeText),
    devCodeVisibleMain,
    devCodeVisibleGuest,
    devCodeVisibleModal,
    blacklistInputsCount,
    guestOverflow,
    formSubmitCount: networkLog.formSubmitCalls.length,
    sheetsApiCount: networkLog.sheetsApiCalls.length,
    appsScriptGroupCalls: networkLog.appsScriptGroupCalls.length,
    guestDrivePatchCalls: networkLog.guestDrivePatchCalls.length,
    driveApiTsCalls: networkLog.driveApiTsCalls.length,
    pageErrors,
  };

  if (
    autoEntryDev !== 'entry.111111' ||
    autoEntryName !== 'entry.222222' ||
    autoEntryGroup !== 'entry.333333' ||
    !summary.savedMailboxInDrive ||
    !summary.initialInviteUrlChangedOnRegen ||
    !summary.oldTrashedFlag ||
    !summary.deletedNoticeSeen ||
    !summary.vetoBlocked ||
    summary.devCodeVisibleMain ||
    summary.devCodeVisibleGuest ||
    summary.devCodeVisibleModal ||
    summary.blacklistInputsCount !== 0 ||
    summary.guestOverflow ||
    summary.formSubmitCount < 1 ||
    summary.sheetsApiCount < 1 ||
    summary.appsScriptGroupCalls !== 0 ||
    summary.guestDrivePatchCalls !== 0 ||
    summary.driveApiTsCalls !== 0 ||
    summary.pageErrors.length > 0
  ) {
    throw new Error('VERIFICATION_FAILED: ' + JSON.stringify(summary));
  }

  return summary;
}
