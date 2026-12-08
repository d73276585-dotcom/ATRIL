// ============================================================================
// GOOGLE APPS SCRIPT - ACTIVACIÓN DE LICENCIAS ATRIL (CODIGO / ESTADO / FECHA DE USO)
// ============================================================================
// Hoja de cálculo de licencias:
// https://docs.google.com/spreadsheets/d/1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE/edit
// Columnas esperadas en la fila 1: CODIGO | ESTADO | FECHA DE USO
// ============================================================================

var LICENSE_SPREADSHEET_ID = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';

function buildJsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function normalizeLicenseCode_(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

function findLicenseSheet_(spreadsheet) {
  var sheets = spreadsheet.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var sheet = sheets[i];
    var lastCol = Math.max(sheet.getLastColumn(), 3);
    if (sheet.getLastRow() < 1) continue;
    var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    var upperHeaders = headers.map(function (h) {
      return String(h || '').trim().toUpperCase();
    });
    if (upperHeaders.indexOf('CODIGO') !== -1 && upperHeaders.indexOf('ESTADO') !== -1) {
      return {
        sheet: sheet,
        codigoCol: upperHeaders.indexOf('CODIGO') + 1,
        estadoCol: upperHeaders.indexOf('ESTADO') + 1,
        fechaCol:
          upperHeaders.indexOf('FECHA DE USO') !== -1
            ? upperHeaders.indexOf('FECHA DE USO') + 1
            : 3,
      };
    }
  }
  return null;
}

function processLicenseActivation_(codigoInput, emailInput, deviceIdInput) {
  var codigo = normalizeLicenseCode_(codigoInput);
  if (!codigo) {
    return {
      authorized: false,
      status: 'ERROR',
      reason: 'Debes ingresar un código ATR-... válido.',
    };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    var ss =
      SpreadsheetApp.getActiveSpreadsheet() ||
      SpreadsheetApp.openById(LICENSE_SPREADSHEET_ID);
    var target = findLicenseSheet_(ss);

    if (!target) {
      return {
        authorized: false,
        status: 'ERROR',
        reason: 'No se encontraron las columnas CODIGO y ESTADO en la hoja de licencias.',
      };
    }

    var sheet = target.sheet;
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      return {
        authorized: false,
        status: 'NOT_FOUND',
        reason: 'La hoja de licencias aún no tiene códigos registrados.',
      };
    }

    var numCols = Math.max(target.codigoCol, target.estadoCol, target.fechaCol);
    var values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();

    for (var r = 0; r < values.length; r++) {
      var rowNumber = r + 2;
      var cellCode = normalizeLicenseCode_(values[r][target.codigoCol - 1]);
      if (!cellCode || cellCode !== codigo) continue;

      var estadoActual = String(values[r][target.estadoCol - 1] || '')
        .trim()
        .toUpperCase();
      var fechaExistente = String(values[r][target.fechaCol - 1] || '').trim();

      if (estadoActual === 'DISPONIBLE') {
        var now = new Date();
        var tz = ss.getSpreadsheetTimeZone() || 'America/La_Paz';
        var fechaTexto = Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm:ss');

        sheet.getRange(rowNumber, target.estadoCol).setValue('USADO');
        sheet.getRange(rowNumber, target.fechaCol).setValue(fechaTexto);
        SpreadsheetApp.flush();

        return {
          authorized: true,
          status: 'USADO',
          codigo: codigo,
          email: String(emailInput || '').trim().toLowerCase(),
          deviceId: String(deviceIdInput || '').trim().toUpperCase(),
          usedAt: fechaTexto,
          message: 'Dispositivo activado correctamente.',
        };
      }

      if (estadoActual === 'USADO') {
        return {
          authorized: false,
          status: 'USADO',
          usedAt: fechaExistente,
          reason:
            'Este código ya fue USADO anteriormente' +
            (fechaExistente ? ' (' + fechaExistente + ')' : '') +
            '. Para activar otro equipo, solicita un nuevo código.',
        };
      }

      return {
        authorized: false,
        status: estadoActual || 'BLOCKED',
        reason:
          'Este código no está DISPONIBLE para activación (Estado actual: ' +
          (estadoActual || 'VACIO') +
          ').',
      };
    }

    return {
      authorized: false,
      status: 'NOT_FOUND',
      reason:
        'El código no figura como DISPONIBLE en la hoja de activación. Envíalo primero al administrador por WhatsApp.',
    };
  } catch (err) {
    return {
      authorized: false,
      status: 'ERROR',
      reason: 'Error interno al verificar licencia: ' + String(err),
    };
  } finally {
    lock.releaseLock();
  }
}

function processVerifyLicense_(codigoInput) {
  var codigo = normalizeLicenseCode_(codigoInput);
  if (!codigo) {
    return {
      authorized: false,
      status: 'REVOKED',
      reason: 'Código de licencia faltante.',
    };
  }

  try {
    var ss =
      SpreadsheetApp.getActiveSpreadsheet() ||
      SpreadsheetApp.openById(LICENSE_SPREADSHEET_ID);
    var target = findLicenseSheet_(ss);
    if (!target) {
      return { authorized: true, status: 'INCONCLUSIVE' };
    }

    var sheet = target.sheet;
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      return {
        authorized: false,
        status: 'REVOKED',
        reason: 'Tu código de activación ya no figura en la hoja de licencias.',
      };
    }

    var numCols = Math.max(target.codigoCol, target.estadoCol);
    var values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();
    for (var r = 0; r < values.length; r++) {
      var cellCode = normalizeLicenseCode_(values[r][target.codigoCol - 1]);
      if (!cellCode || cellCode !== codigo) continue;

      var estadoActual = String(values[r][target.estadoCol - 1] || '')
        .trim()
        .toUpperCase();
      if (estadoActual === 'USADO' || estadoActual === 'DISPONIBLE' || estadoActual === 'ACTIVO') {
        return {
          authorized: true,
          status: estadoActual,
          codigo: codigo,
        };
      }
      return {
        authorized: false,
        status: estadoActual || 'REVOKED',
        reason:
          'Tu código fue revocado o bloqueado por el administrador (Estado: ' +
          (estadoActual || 'VACIO') +
          ').',
      };
    }

    return {
      authorized: false,
      status: 'REVOKED',
      reason: 'Tu código de activación fue eliminado de la hoja de licencias.',
    };
  } catch (err) {
    return {
      status: 'ERROR',
      reason: 'Error temporal al verificar licencia: ' + String(err),
    };
  }
}

function normalizeGroupJoinId_(value) {
  var clean = String(value || '').trim();
  return /^[a-zA-Z0-9_-]{8,128}$/.test(clean) ? clean : '';
}

function normalizeJoinDeviceId_(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 64);
}

function normalizeJoinName_(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 80) || 'Integrante';
}

function readGroupJoinsList_(groupId) {
  var raw = PropertiesService.getScriptProperties().getProperty('ATRIL_GRP_JOINS_' + groupId);
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed && parsed.joins) ? parsed.joins : [];
  } catch (err) {
    return [];
  }
}

function processRegisterGroupJoin_(groupIdInput, deviceIdInput, nameInput) {
  var groupId = normalizeGroupJoinId_(groupIdInput);
  var deviceId = normalizeJoinDeviceId_(deviceIdInput);
  if (!groupId || !deviceId) {
    return {
      ok: false,
      updated: false,
      reason: 'groupId o deviceId inválido.',
    };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    var nowIso = new Date().toISOString();
    var cleanName = normalizeJoinName_(nameInput);
    var joins = readGroupJoinsList_(groupId);
    var updated = [];
    var existingJoinedAt = '';

    for (var i = 0; i < joins.length; i++) {
      var item = joins[i];
      if (!item || !item.deviceId) continue;
      var itemId = normalizeJoinDeviceId_(item.deviceId);
      if (!itemId) continue;
      if (itemId === deviceId) {
        existingJoinedAt = String(item.joinedAt || '');
        continue;
      }
      updated.push({
        deviceId: itemId,
        name: normalizeJoinName_(item.name),
        joinedAt: String(item.joinedAt || nowIso),
        lastSeenAt: String(item.lastSeenAt || item.joinedAt || nowIso),
      });
    }

    var entry = {
      deviceId: deviceId,
      name: cleanName,
      joinedAt: existingJoinedAt || nowIso,
      lastSeenAt: nowIso,
    };
    updated.unshift(entry);
    if (updated.length > 60) {
      updated = updated.slice(0, 60);
    }

    PropertiesService.getScriptProperties().setProperty(
      'ATRIL_GRP_JOINS_' + groupId,
      JSON.stringify({ joins: updated })
    );

    return {
      ok: true,
      updated: true,
      entry: entry,
      joins: updated,
    };
  } catch (err) {
    return {
      ok: false,
      updated: false,
      reason: 'No se pudo registrar el ingreso: ' + String(err),
    };
  } finally {
    lock.releaseLock();
  }
}

function processGetGroupJoins_(groupIdInput) {
  var groupId = normalizeGroupJoinId_(groupIdInput);
  if (!groupId) {
    return { ok: true, joins: [] };
  }
  return {
    ok: true,
    joins: readGroupJoinsList_(groupId),
  };
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  var action = String(params.action || '').trim();

  if (action === 'getGroupJoins' && params.groupId) {
    return buildJsonResponse_(processGetGroupJoins_(params.groupId));
  }
  if (action === 'registerGroupJoin' && params.groupId && params.deviceId) {
    return buildJsonResponse_(
      processRegisterGroupJoin_(params.groupId, params.deviceId, params.name)
    );
  }
  if (action === 'verifyLicense' && params.codigo) {
    return buildJsonResponse_(processVerifyLicense_(params.codigo));
  }
  if (action === 'activateLicense' || params.codigo) {
    var result = processLicenseActivation_(params.codigo, params.email, params.deviceId);
    return buildJsonResponse_(result);
  }

  return buildJsonResponse_({
    ok: true,
    service: 'ATRIL Licencias',
    spreadsheetId: LICENSE_SPREADSHEET_ID,
    status: 'ready',
  });
}

function doPost(e) {
  var body = {};
  try {
    if (e && e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    }
  } catch (err) {
    return buildJsonResponse_({
      authorized: false,
      status: 'ERROR',
      reason: 'JSON inválido recibido en doPost.',
    });
  }

  var action = String(body.action || '').trim();
  if (action === 'registerGroupJoin') {
    return buildJsonResponse_(
      processRegisterGroupJoin_(body.groupId, body.deviceId, body.name)
    );
  }
  if (action === 'getGroupJoins') {
    return buildJsonResponse_(processGetGroupJoins_(body.groupId));
  }
  if (action === 'verifyLicense' && body.codigo) {
    return buildJsonResponse_(processVerifyLicense_(body.codigo));
  }
  if (action === 'activateLicense' || body.codigo) {
    var result = processLicenseActivation_(body.codigo, body.email, body.deviceId);
    return buildJsonResponse_(result);
  }

  return buildJsonResponse_({
    authorized: false,
    status: 'ERROR',
    reason: 'Acción no reconocida en el servicio de licencias: ' + action,
  });
}
