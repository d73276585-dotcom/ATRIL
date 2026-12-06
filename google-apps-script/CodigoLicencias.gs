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

var GROUP_JOINS_SHEET_NAME = 'GRUPOS_INGRESOS';

function ensureGroupJoinsSheet_(ss) {
  var sheet = ss.getSheetByName(GROUP_JOINS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(GROUP_JOINS_SHEET_NAME);
    sheet
      .getRange(1, 1, 1, 7)
      .setValues([['GROUP_ID', 'DEVICE_ID', 'NAME', 'EMAIL', 'JOINED_AT', 'LAST_SEEN_AT', 'STATUS']]);
    sheet.setFrozenRows(1);
  } else if (sheet.getLastRow() < 1) {
    sheet
      .getRange(1, 1, 1, 7)
      .setValues([['GROUP_ID', 'DEVICE_ID', 'NAME', 'EMAIL', 'JOINED_AT', 'LAST_SEEN_AT', 'STATUS']]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function processRegisterGroupJoin_(params) {
  var groupId = String((params && (params.spreadsheetId || params.groupId)) || '').trim();
  var deviceId = String((params && params.deviceId) || '')
    .trim()
    .toUpperCase();
  var name = String((params && params.name) || '').trim() || 'Integrante';
  var email = String((params && params.email) || '')
    .trim()
    .toLowerCase();
  var nowIso = new Date().toISOString();
  var joinedAtInput = String((params && params.joinedAt) || '').trim() || nowIso;
  var lastSeenAtInput = String((params && params.lastSeenAt) || '').trim() || nowIso;

  if (!groupId || !deviceId) {
    return {
      ok: false,
      allowed: true,
      reason: 'Falta spreadsheetId o deviceId.',
    };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ss =
      SpreadsheetApp.getActiveSpreadsheet() ||
      SpreadsheetApp.openById(LICENSE_SPREADSHEET_ID);
    var sheet = ensureGroupJoinsSheet_(ss);
    var lastRow = sheet.getLastRow();

    if (lastRow >= 2) {
      var values = sheet.getRange(2, 1, lastRow - 1, 7).getValues();
      for (var r = 0; r < values.length; r++) {
        var rowGroupId = String(values[r][0] || '').trim();
        var rowDevId = String(values[r][1] || '')
          .trim()
          .toUpperCase();
        if (rowGroupId !== groupId || rowDevId !== deviceId) continue;

        var existingName = String(values[r][2] || '').trim() || 'Integrante';
        var existingEmail = String(values[r][3] || '')
          .trim()
          .toLowerCase();
        var existingJoinedAt = String(values[r][4] || '').trim() || joinedAtInput;
        var existingStatus = String(values[r][6] || 'ACTIVE')
          .trim()
          .toUpperCase();

        var chosenName = name !== 'Integrante' ? name : existingName;
        var chosenEmail = email || existingEmail;
        var rowNumber = r + 2;

        if (existingStatus === 'BLOCKED') {
          sheet.getRange(rowNumber, 3, 1, 4).setValues([[chosenName, chosenEmail, existingJoinedAt, lastSeenAtInput]]);
          SpreadsheetApp.flush();
          return {
            ok: true,
            allowed: false,
            blocked: true,
            status: 'BLOCKED',
            reason:
              'Este dispositivo está en la lista negra del grupo. El administrador retiró tu autorización.',
          };
        }

        sheet
          .getRange(rowNumber, 3, 1, 5)
          .setValues([[chosenName, chosenEmail, existingJoinedAt, lastSeenAtInput, 'ACTIVE']]);
        SpreadsheetApp.flush();
        return {
          ok: true,
          allowed: true,
          status: 'ACTIVE',
          entry: {
            deviceId: deviceId,
            name: chosenName,
            email: chosenEmail || undefined,
            joinedAt: existingJoinedAt,
            lastSeenAt: lastSeenAtInput,
          },
        };
      }
    }

    sheet.appendRow([groupId, deviceId, name, email, joinedAtInput, lastSeenAtInput, 'ACTIVE']);
    SpreadsheetApp.flush();
    return {
      ok: true,
      allowed: true,
      status: 'ACTIVE',
      entry: {
        deviceId: deviceId,
        name: name,
        email: email || undefined,
        joinedAt: joinedAtInput,
        lastSeenAt: lastSeenAtInput,
      },
    };
  } catch (err) {
    return {
      ok: false,
      allowed: true,
      reason: 'Error interno al registrar ingreso: ' + String(err),
    };
  } finally {
    lock.releaseLock();
  }
}

function processListGroupJoins_(params) {
  var groupId = String((params && (params.spreadsheetId || params.groupId)) || '').trim();
  if (!groupId) {
    return {
      ok: false,
      joinedDevices: [],
      blockedDevices: [],
      reason: 'Falta spreadsheetId.',
    };
  }

  try {
    var ss =
      SpreadsheetApp.getActiveSpreadsheet() ||
      SpreadsheetApp.openById(LICENSE_SPREADSHEET_ID);
    var sheet = ss.getSheetByName(GROUP_JOINS_SHEET_NAME);
    if (!sheet || sheet.getLastRow() < 2) {
      return {
        ok: true,
        spreadsheetId: groupId,
        joinedDevices: [],
        blockedDevices: [],
      };
    }

    var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 7).getValues();
    var joinedDevices = [];
    var blockedDevices = [];

    for (var r = 0; r < values.length; r++) {
      var rowGroupId = String(values[r][0] || '').trim();
      if (rowGroupId !== groupId) continue;

      var devId = String(values[r][1] || '')
        .trim()
        .toUpperCase();
      if (!devId) continue;

      var entry = {
        deviceId: devId,
        name: String(values[r][2] || '').trim() || 'Integrante',
        email: String(values[r][3] || '')
          .trim()
          .toLowerCase() || undefined,
        joinedAt: String(values[r][4] || '').trim() || new Date().toISOString(),
        lastSeenAt:
          String(values[r][5] || '').trim() ||
          String(values[r][4] || '').trim() ||
          new Date().toISOString(),
      };
      var status = String(values[r][6] || 'ACTIVE')
        .trim()
        .toUpperCase();
      if (status === 'BLOCKED') {
        blockedDevices.push(entry);
      } else {
        joinedDevices.push(entry);
      }
    }

    joinedDevices.sort(function (a, b) {
      return String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''));
    });

    return {
      ok: true,
      spreadsheetId: groupId,
      joinedDevices: joinedDevices,
      blockedDevices: blockedDevices,
    };
  } catch (err) {
    return {
      ok: false,
      joinedDevices: [],
      blockedDevices: [],
      reason: 'Error al consultar ingresos: ' + String(err),
    };
  }
}

function processSetGroupDeviceStatus_(params) {
  var groupId = String((params && (params.spreadsheetId || params.groupId)) || '').trim();
  var deviceId = String((params && params.deviceId) || '')
    .trim()
    .toUpperCase();
  var status =
    String((params && params.status) || 'BLOCKED')
      .trim()
      .toUpperCase() === 'ACTIVE'
      ? 'ACTIVE'
      : 'BLOCKED';
  var name = String((params && params.name) || '').trim() || 'Integrante';
  var email = String((params && params.email) || '')
    .trim()
    .toLowerCase();
  var nowIso = new Date().toISOString();

  if (!groupId || !deviceId) {
    return { ok: false, reason: 'Falta spreadsheetId o deviceId.' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ss =
      SpreadsheetApp.getActiveSpreadsheet() ||
      SpreadsheetApp.openById(LICENSE_SPREADSHEET_ID);
    var sheet = ensureGroupJoinsSheet_(ss);
    var lastRow = sheet.getLastRow();

    if (lastRow >= 2) {
      var values = sheet.getRange(2, 1, lastRow - 1, 7).getValues();
      for (var r = 0; r < values.length; r++) {
        var rowGroupId = String(values[r][0] || '').trim();
        var rowDevId = String(values[r][1] || '')
          .trim()
          .toUpperCase();
        if (rowGroupId !== groupId || rowDevId !== deviceId) continue;
        sheet.getRange(r + 2, 7).setValue(status);
        SpreadsheetApp.flush();
        return { ok: true, spreadsheetId: groupId, deviceId: deviceId, status: status };
      }
    }

    sheet.appendRow([groupId, deviceId, name, email, nowIso, nowIso, status]);
    SpreadsheetApp.flush();
    return { ok: true, spreadsheetId: groupId, deviceId: deviceId, status: status };
  } catch (err) {
    return { ok: false, reason: 'Error al actualizar estado: ' + String(err) };
  } finally {
    lock.releaseLock();
  }
}

function extractDriveConfirmDownloadUrl_(htmlText, fileId) {
  var text = String(htmlText || '');
  var confirmMatch = text.match(/confirm=([0-9A-Za-z_-]+)/);
  var uuidMatch = text.match(/name="uuid"\s+value="([^"]+)"/i) || text.match(/uuid=([0-9A-Za-z_-]+)/);
  if (confirmMatch || uuidMatch) {
    var url =
      'https://drive.usercontent.google.com/download?id=' +
      encodeURIComponent(fileId) +
      '&export=download&confirm=' +
      encodeURIComponent(confirmMatch ? confirmMatch[1] : 't');
    if (uuidMatch) {
      url += '&uuid=' + encodeURIComponent(uuidMatch[1]);
    }
    return url;
  }
  return null;
}

function fetchPublicDriveJsonViaUrlFetch_(fileId) {
  var candidates = [
    'https://drive.usercontent.google.com/download?id=' +
      encodeURIComponent(fileId) +
      '&export=download&confirm=t',
    'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(fileId),
  ];

  var lastStatus = 0;
  var sawLoginWall = false;

  for (var i = 0; i < candidates.length; i++) {
    try {
      var res = UrlFetchApp.fetch(candidates[i], {
        muteHttpExceptions: true,
        followRedirects: true,
      });
      var code = res.getResponseCode();
      lastStatus = code;
      var body = res.getContentText('UTF-8') || '';

      if (code === 200) {
        var trimmed = body.trim();
        if (trimmed && (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[')) {
          try {
            var parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object') {
              return { ok: true, parsed: parsed };
            }
          } catch (jsonErr) {
            // continue checking interstitials
          }
        }

        var confirmUrl = extractDriveConfirmDownloadUrl_(body, fileId);
        if (confirmUrl) {
          var confirmRes = UrlFetchApp.fetch(confirmUrl, {
            muteHttpExceptions: true,
            followRedirects: true,
          });
          if (confirmRes.getResponseCode() === 200) {
            var confirmText = (confirmRes.getContentText('UTF-8') || '').trim();
            if (confirmText && (confirmText.charAt(0) === '{' || confirmText.charAt(0) === '[')) {
              try {
                var parsedConfirm = JSON.parse(confirmText);
                if (parsedConfirm && typeof parsedConfirm === 'object') {
                  return { ok: true, parsed: parsedConfirm };
                }
              } catch (jsonErr2) {
                // ignore
              }
            }
          }
        }

        var lowerBody = body.toLowerCase();
        if (
          lowerBody.indexOf('accounts.google.com') !== -1 ||
          lowerBody.indexOf('servicelogin') !== -1 ||
          lowerBody.indexOf('request access') !== -1 ||
          lowerBody.indexOf('solicitar acceso') !== -1 ||
          lowerBody.indexOf('need access') !== -1
        ) {
          sawLoginWall = true;
        }
      } else if (code === 401 || code === 403) {
        sawLoginWall = true;
      } else if (code === 404) {
        // Keep checking next URL before declaring 404
      }
    } catch (fetchErr) {
      // Try next public URL
    }
  }

  return {
    ok: false,
    httpStatus: lastStatus,
    sawLoginWall: sawLoginWall,
  };
}

function buildActiveGroupPayload_(fileId, title, parsed, params, source) {
  var topDeleted = Boolean(parsed && parsed.deleted);
  var topStatus = String((parsed && parsed.status) || '').trim().toUpperCase();
  var accessDeleted = Boolean(
    parsed &&
      parsed.groupAccess &&
      (parsed.groupAccess.deleted ||
        String(parsed.groupAccess.status || '').trim().toUpperCase() === 'DELETED')
  );

  if (topDeleted || topStatus === 'DELETED' || accessDeleted) {
    return {
      ok: false,
      deleted: true,
      status: 'DELETED',
      httpStatus: 404,
      reason: 'El administrador eliminó este grupo.',
    };
  }

  if (params && params.deviceId) {
    var joinCheck = processRegisterGroupJoin_({
      spreadsheetId: fileId,
      deviceId: params.deviceId,
      name: params.name,
      email: params.email,
    });
    if (joinCheck && joinCheck.allowed === false) {
      return {
        ok: false,
        deleted: false,
        status: 'FORBIDDEN',
        httpStatus: 403,
        reason:
          joinCheck.reason ||
          'Este dispositivo no tiene autorización para acceder a este grupo.',
      };
    }
  }

  var resolvedTitle = String(title || (parsed && parsed.name) || 'Grupo Compartido - Atril').trim();
  return {
    ok: true,
    id: fileId,
    title: resolvedTitle,
    name: resolvedTitle,
    status: 'ACTIVE',
    source: source || 'driveapp',
    data: parsed,
  };
}

function processGetGroup_(params) {
  var fileId = String(
    (params && (params.fileId || params.spreadsheetId || params.groupId || params.id)) || ''
  ).trim();
  if (!fileId) {
    return {
      ok: false,
      deleted: false,
      status: 'ERROR',
      httpStatus: 400,
      reason: 'Falta fileId para leer el grupo.',
    };
  }

  var driveViewUrl = 'https://drive.google.com/file/d/' + encodeURIComponent(fileId) + '/view';

  try {
    var file = DriveApp.getFileById(fileId);
    if (file.isTrashed()) {
      return {
        ok: false,
        deleted: true,
        status: 'DELETED',
        httpStatus: 404,
        reason: 'El administrador eliminó este grupo.',
      };
    }

    var rawText = file.getBlob().getDataAsString('UTF-8');
    var parsed = JSON.parse(rawText);
    return buildActiveGroupPayload_(file.getId(), file.getName(), parsed, params, 'driveapp');
  } catch (err) {
    // Fallback para grupos creados por otros usuarios con permiso público "anyone/reader":
    // DriveApp.getFileById puede fallar entre cuentas distintas, pero UrlFetchApp lee la descarga pública.
    var publicFallback = fetchPublicDriveJsonViaUrlFetch_(fileId);
    if (publicFallback && publicFallback.ok && publicFallback.parsed) {
      return buildActiveGroupPayload_(
        fileId,
        publicFallback.parsed.name || 'Grupo Compartido - Atril',
        publicFallback.parsed,
        params,
        'public-download'
      );
    }

    var msg = String(err || '');
    var lower = msg.toLowerCase();
    var isScriptAuthError =
      lower.indexOf('driveapp.getfilebyid') !== -1 ||
      lower.indexOf('specified permissions') !== -1 ||
      lower.indexOf('permisos suficientes') !== -1 ||
      ((lower.indexOf('permission') !== -1 || lower.indexOf('permiso') !== -1) &&
        lower.indexOf('no item') === -1 &&
        lower.indexOf('no se ha encontrado') === -1);
    var isCombinedMissingOrPrivate =
      lower.indexOf('no item with the given id') !== -1 ||
      lower.indexOf('no se ha encontrado ningún elemento') !== -1 ||
      lower.indexOf('not found') !== -1;
    var isConfirmedDeleted =
      lower.indexOf('deleted') !== -1 ||
      lower.indexOf('eliminado') !== -1 ||
      lower.indexOf('trashed') !== -1 ||
      lower.indexOf('papelera') !== -1;

    if (publicFallback && publicFallback.httpStatus === 404 && !publicFallback.sawLoginWall) {
      return {
        ok: false,
        deleted: true,
        status: 'DELETED',
        httpStatus: 404,
        driveUrl: driveViewUrl,
        reason: 'El administrador eliminó este grupo o el archivo no existe en Drive.',
      };
    }

    if (isScriptAuthError) {
      return {
        ok: false,
        deleted: false,
        status: 'FORBIDDEN',
        httpStatus: 403,
        driveUrl: driveViewUrl,
        reason:
          'El script de Google Apps Script necesita autorización para leer archivos de Drive (403): ' +
          msg,
      };
    }

    if (isConfirmedDeleted) {
      return {
        ok: false,
        deleted: true,
        status: 'DELETED',
        httpStatus: 404,
        driveUrl: driveViewUrl,
        reason: 'El administrador eliminó este grupo.',
      };
    }

    if (isCombinedMissingOrPrivate || (publicFallback && publicFallback.sawLoginWall)) {
      return {
        ok: false,
        deleted: false,
        status: 'FORBIDDEN',
        httpStatus: 403,
        driveUrl: driveViewUrl,
        reason:
          'No se puede acceder al archivo del grupo en Drive. Verifica que el enlace público ("Cualquier persona con el enlace" como Lector) esté activo: ' +
          driveViewUrl,
      };
    }

    return {
      ok: false,
      deleted: false,
      status: 'ERROR',
      httpStatus: 500,
      driveUrl: driveViewUrl,
      reason: 'Error al leer el archivo del grupo: ' + msg,
    };
  }
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  var action = String(params.action || '').trim();

  if (action === 'getGroup') {
    return buildJsonResponse_(processGetGroup_(params));
  }
  if (action === 'registerGroupJoin') {
    return buildJsonResponse_(processRegisterGroupJoin_(params));
  }
  if (action === 'listGroupJoins') {
    return buildJsonResponse_(processListGroupJoins_(params));
  }
  if (action === 'setGroupDeviceStatus') {
    return buildJsonResponse_(processSetGroupDeviceStatus_(params));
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
  if (action === 'getGroup') {
    return buildJsonResponse_(processGetGroup_(body));
  }
  if (action === 'registerGroupJoin') {
    return buildJsonResponse_(processRegisterGroupJoin_(body));
  }
  if (action === 'listGroupJoins') {
    return buildJsonResponse_(processListGroupJoins_(body));
  }
  if (action === 'setGroupDeviceStatus') {
    return buildJsonResponse_(processSetGroupDeviceStatus_(body));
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

