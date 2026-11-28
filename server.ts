import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import {
  ACTIVATION_SPREADSHEET_ID,
  evaluateSheetActivationRows,
  parseCsvRows,
  validateCodeBelongsToDevice,
} from './src/utils/activation.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const SPREADSHEET_ID_REGEX = /^[a-zA-Z0-9_-]{25,80}$/;
const GROUP_KEY_REGEX = /^[a-zA-Z0-9_-]{8,90}$/;

interface StoredGroupDevice {
  deviceId: string;
  name: string;
  email?: string;
  joinedAt: string;
  lastSeenAt: string;
}

interface StoredGroupRegistry {
  joinedDevices: StoredGroupDevice[];
  blockedDevices: StoredGroupDevice[];
  blockedEmails: string[];
}

const DATA_DIR = path.resolve(__dirname, '.atril-data');
const GROUP_ACCESS_FILE = path.join(DATA_DIR, 'group-access.json');

function readAllGroupRegistries(): Record<string, StoredGroupRegistry> {
  try {
    if (!fs.existsSync(GROUP_ACCESS_FILE)) return {};
    const raw = fs.readFileSync(GROUP_ACCESS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAllGroupRegistries(data: Record<string, StoredGroupRegistry>): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(GROUP_ACCESS_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // ignore disk errors
  }
}

function getGroupRegistry(
  store: Record<string, StoredGroupRegistry>,
  sheetId: string
): StoredGroupRegistry {
  if (!store[sheetId]) {
    store[sheetId] = { joinedDevices: [], blockedDevices: [], blockedEmails: [] };
  }
  if (!Array.isArray(store[sheetId].blockedEmails)) {
    store[sheetId].blockedEmails = [];
  }
  return store[sheetId];
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const groupStore = readAllGroupRegistries();

  // Activation verification against the hardcoded Google Spreadsheet
  app.post('/api/activation/verify', async (req, res) => {
    try {
      const { code, deviceId } = (req.body ?? {}) as {
        code?: string;
        deviceId?: string;
      };

      if (typeof code !== 'string' || typeof deviceId !== 'string') {
        res.status(400).json({
          authorized: false,
          reason: 'Falta el código o el identificador de dispositivo.',
        });
        return;
      }

      const deviceCheck = validateCodeBelongsToDevice(code, deviceId);
      if (!deviceCheck.valid) {
        res.status(403).json({
          authorized: false,
          reason: deviceCheck.reason,
        });
        return;
      }

      // Hardcoded destination URL prevents SSRF
      const csvUrl = `https://docs.google.com/spreadsheets/d/${ACTIVATION_SPREADSHEET_ID}/export?format=csv`;
      const sheetRes = await fetch(csvUrl, {
        headers: {
          'User-Agent': 'Atril-Verifier/1.0',
        },
        redirect: 'follow',
      });

      const contentType = sheetRes.headers.get('content-type') || '';
      const bodyText = await sheetRes.text();

      if (!sheetRes.ok || contentType.includes('text/html') || bodyText.trim().startsWith('<!DOCTYPE')) {
        res.status(200).json({
          authorized: false,
          sheetAccessRestricted: true,
          reason:
            'No se pudo validar tu código en este momento. Intenta de nuevo en unos segundos o consulta con el administrador.',
        });
        return;
      }

      const rows = parseCsvRows(bodyText);
      const evaluation = evaluateSheetActivationRows(rows, code, deviceId);

      res.status(200).json({
        authorized: evaluation.authorized,
        reason: evaluation.reason,
      });
    } catch (err) {
      console.error('Activation verification error:', err);
      res.status(500).json({
        authorized: false,
        reason: 'Error de conexión al consultar la hoja de cálculo de activación.',
      });
    }
  });

  // Track joined members by deviceId and enforce device blacklist per group
  app.post('/api/groups/:sheetId/join', (req, res) => {
    const sheetId = (req.params.sheetId || '').trim();
    if (!GROUP_KEY_REGEX.test(sheetId)) {
      res.status(400).json({ allowed: false, reason: 'ID de grupo inválido.' });
      return;
    }

    const { deviceId, name, email } = (req.body ?? {}) as {
      deviceId?: string;
      name?: string;
      email?: string;
    };

    const normDevice = (deviceId || '').trim().toUpperCase();
    const normEmail = (email || '').trim().toLowerCase();
    if (!normDevice) {
      res.status(400).json({ allowed: false, reason: 'Dispositivo no identificado.' });
      return;
    }

    const reg = getGroupRegistry(groupStore, sheetId);
    const blockedDeviceMatch = reg.blockedDevices.find(
      (d) =>
        d.deviceId.toUpperCase() === normDevice ||
        (Boolean(normEmail) && (d.email || '').trim().toLowerCase() === normEmail)
    );
    const blockedEmailMatch =
      Boolean(normEmail) &&
      reg.blockedEmails.some((e) => e.trim().toLowerCase() === normEmail);

    if (blockedDeviceMatch || blockedEmailMatch) {
      res.status(403).json({
        allowed: false,
        blocked: true,
        reason:
          'Este dispositivo o cuenta está en la lista negra del grupo. El administrador retiró tu autorización.',
      });
      return;
    }

    const now = new Date().toISOString();
    const cleanName = (name || '').trim() || 'Integrante';
    const existingIdx = reg.joinedDevices.findIndex(
      (d) => d.deviceId.toUpperCase() === normDevice
    );
    if (existingIdx >= 0) {
      reg.joinedDevices[existingIdx] = {
        ...reg.joinedDevices[existingIdx],
        name: name?.trim() ? cleanName : reg.joinedDevices[existingIdx].name,
        email: normEmail || reg.joinedDevices[existingIdx].email,
        lastSeenAt: now,
      };
    } else {
      reg.joinedDevices.unshift({
        deviceId: normDevice,
        name: cleanName,
        email: normEmail || undefined,
        joinedAt: now,
        lastSeenAt: now,
      });
    }

    writeAllGroupRegistries(groupStore);
    res.json({
      allowed: true,
      joinedDevices: reg.joinedDevices,
      blockedDevices: reg.blockedDevices,
      blockedEmails: reg.blockedEmails,
    });
  });

  app.get('/api/groups/:sheetId/access', (req, res) => {
    const sheetId = (req.params.sheetId || '').trim();
    if (!GROUP_KEY_REGEX.test(sheetId)) {
      res.status(400).json({ error: 'ID de grupo inválido.' });
      return;
    }
    const reg = getGroupRegistry(groupStore, sheetId);
    res.json({
      joinedDevices: reg.joinedDevices,
      blockedDevices: reg.blockedDevices,
      blockedEmails: reg.blockedEmails,
    });
  });

  app.post('/api/groups/:sheetId/block', (req, res) => {
    const sheetId = (req.params.sheetId || '').trim();
    if (!GROUP_KEY_REGEX.test(sheetId)) {
      res.status(400).json({ error: 'ID de grupo inválido.' });
      return;
    }
    const { deviceId, name, email } = (req.body ?? {}) as {
      deviceId?: string;
      name?: string;
      email?: string;
    };
    const normDevice = (deviceId || '').trim().toUpperCase();
    if (!normDevice) {
      res.status(400).json({ error: 'Falta deviceId.' });
      return;
    }
    const reg = getGroupRegistry(groupStore, sheetId);
    const existing = reg.joinedDevices.find(
      (d) => d.deviceId.toUpperCase() === normDevice
    );
    reg.joinedDevices = reg.joinedDevices.filter(
      (d) => d.deviceId.toUpperCase() !== normDevice
    );
    const now = new Date().toISOString();
    const resolvedEmail = (email || existing?.email || '').trim().toLowerCase() || undefined;
    const entry: StoredGroupDevice = {
      deviceId: normDevice,
      name: (name || existing?.name || 'Integrante').trim(),
      email: resolvedEmail,
      joinedAt: existing?.joinedAt || now,
      lastSeenAt: now,
    };
    reg.blockedDevices = [
      entry,
      ...reg.blockedDevices.filter((d) => d.deviceId.toUpperCase() !== normDevice),
    ];
    if (resolvedEmail && !reg.blockedEmails.includes(resolvedEmail)) {
      reg.blockedEmails.push(resolvedEmail);
    }
    writeAllGroupRegistries(groupStore);
    res.json({
      joinedDevices: reg.joinedDevices,
      blockedDevices: reg.blockedDevices,
      blockedEmails: reg.blockedEmails,
    });
  });

  app.post('/api/groups/:sheetId/unblock', (req, res) => {
    const sheetId = (req.params.sheetId || '').trim();
    if (!GROUP_KEY_REGEX.test(sheetId)) {
      res.status(400).json({ error: 'ID de grupo inválido.' });
      return;
    }
    const { deviceId, email } = (req.body ?? {}) as { deviceId?: string; email?: string };
    const normDevice = (deviceId || '').trim().toUpperCase();
    if (!normDevice) {
      res.status(400).json({ error: 'Falta deviceId.' });
      return;
    }
    const reg = getGroupRegistry(groupStore, sheetId);
    const removedEntry = reg.blockedDevices.find(
      (d) => d.deviceId.toUpperCase() === normDevice
    );
    reg.blockedDevices = reg.blockedDevices.filter(
      (d) => d.deviceId.toUpperCase() !== normDevice
    );
    const emailToRemove = (email || removedEntry?.email || '').trim().toLowerCase();
    if (emailToRemove) {
      reg.blockedEmails = reg.blockedEmails.filter(
        (e) => e.trim().toLowerCase() !== emailToRemove
      );
    }
    writeAllGroupRegistries(groupStore);
    res.json({
      joinedDevices: reg.joinedDevices,
      blockedDevices: reg.blockedDevices,
      blockedEmails: reg.blockedEmails,
    });
  });

  // Public read endpoint for shared group spreadsheets (strictly Google Sheets URLs only)
  app.get('/api/sheets/public-read', async (req, res) => {
    try {
      const sheetId = typeof req.query.sheetId === 'string' ? req.query.sheetId.trim() : '';
      if (!SPREADSHEET_ID_REGEX.test(sheetId)) {
        res.status(400).json({ error: 'ID de hoja de cálculo inválido.' });
        return;
      }

      const fetchTabCsv = async (tabName?: string): Promise<string | null> => {
        const base = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:csv`;
        const url = tabName ? `${base}&sheet=${encodeURIComponent(tabName)}` : base;
        const r = await fetch(url, { redirect: 'follow' });
        const ct = r.headers.get('content-type') || '';
        const text = await r.text();
        if (!r.ok || ct.includes('text/html') || text.trim().startsWith('<!DOCTYPE')) {
          return null;
        }
        return text;
      };

      const [cancioneroCsv, repertoriosCsv, tonosCsv, configCsv] = await Promise.all([
        fetchTabCsv('CANCIONERO'),
        fetchTabCsv('REPERTORIOS'),
        fetchTabCsv('TONOS CANTANTES'),
        fetchTabCsv('CONFIG'),
      ]);

      let legacyCancionesCsv: string | null = null;
      let legacyListasCsv: string | null = null;
      if (!cancioneroCsv) {
        [legacyListasCsv, legacyCancionesCsv] = await Promise.all([
          fetchTabCsv('Listas'),
          fetchTabCsv('Canciones'),
        ]);
      }

      let fallbackCsv: string | null = null;
      if (!cancioneroCsv && !legacyCancionesCsv) {
        fallbackCsv = await fetchTabCsv();
        if (!fallbackCsv) {
          const exportUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=csv`;
          const expRes = await fetch(exportUrl, { redirect: 'follow' });
          const expCt = expRes.headers.get('content-type') || '';
          const expText = await expRes.text();
          if (expRes.ok && !expCt.includes('text/html') && !expText.trim().startsWith('<!DOCTYPE')) {
            fallbackCsv = expText;
          }
        }
      }

      if (!cancioneroCsv && !legacyCancionesCsv && !fallbackCsv) {
        res.status(403).json({
          error:
            'La hoja compartida requiere permiso de visualización ("Cualquier persona con el enlace puede ver") o iniciar sesión con Google.',
        });
        return;
      }

      let resolvedTitle = 'Grupo Compartido - Atril';
      try {
        const htmlRes = await fetch(
          `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/htmlview`,
          { redirect: 'follow' }
        );
        if (htmlRes.ok) {
          const html = await htmlRes.text();
          const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
          if (titleMatch?.[1]) {
            const cleaned = titleMatch[1]
              .replace(/\s*-\s*(Google Sheets|Hojas de c[aá]lculo de Google)\s*$/i, '')
              .trim();
            if (cleaned && !cleaned.toLowerCase().includes('sign in')) {
              resolvedTitle = cleaned;
            }
          }
        }
      } catch {
        // Keep default title
      }

      res.json({
        title: resolvedTitle,
        cancioneroCsv: cancioneroCsv ?? '',
        repertoriosCsv: repertoriosCsv ?? '',
        tonosCsv: tonosCsv ?? '',
        configCsv: configCsv ?? '',
        listasCsv: legacyListasCsv ?? '',
        cancionesCsv: legacyCancionesCsv ?? fallbackCsv ?? '',
      });
    } catch (err) {
      console.error('Public sheet read error:', err);
      res.status(500).json({ error: 'No se pudo leer la hoja compartida del grupo.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
