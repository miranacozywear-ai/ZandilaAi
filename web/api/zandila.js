'use strict';

const crypto = require('crypto');
const { getServiceAccountConfig, readCatalog, appendFeedbackRow, readFeedbackRows } = require('../lib/sheets');
const {
  TTS_VOICES,
  DEFAULT_MODELS,
  cleanModelId,
  getApiKey,
  mintLiveToken,
  synthesizeTts,
  generateText
} = require('../lib/gemini');
const {
  classifyVoiceFast,
  buildDashboard,
  queryInventoryDirect
} = require('../lib/query');
const {
  analyzeAttachmentNative,
  buatDraftOperatorNative,
  draftAdminNative,
  tinjauOperatorNative,
  simpanOperatorNative,
  inspectSchemaNative,
  diagnoseZandilaNative
} = require('../lib/operator');

const MAX_BODY_BYTES = 9 * 1024 * 1024;
const GAS_URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec(?:\?.*)?$/i;
const WRITE_INTENT_RE = /\b(?:catat|input|masukkan|masukin|tambah(?:kan)?\s+stok|kurang(?:i)?\s+stok|buat(?:kan)?\s+nota|edit\s+stok|ubah\s+stok|koreksi\s+stok|simpan\s+(?:nota|transaksi|stok))\b/i;

const WRITE_OR_ADMIN_FNS = new Set([
  'draftAdminV14',
  'buatDraftOperatorV8',
  'tinjauOperatorV8',
  'simpanOperatorV8',
  'diagnoseZandilaV15',
  'inspectSchemaV19',
  'bacaFeedbackV36'
]);

const ALLOWED_FNS = new Set([
  'pingWebZandila',
  'statusZandilaV36',
  'statusOperatorV8',
  'dashboardZandila',
  'tanyaZandila',
  'suaraZandilaV36',
  'tokenSuaraLiveV36',
  'laporFeedbackV36',
  ...WRITE_OR_ADMIN_FNS
]);

function sha256Buf(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest();
}

function tokensMatch(a, b) {
  return crypto.timingSafeEqual(sha256Buf('zweb:' + a), sha256Buf('zweb:' + b));
}

function isValidGasUrl(u) {
  return GAS_URL_RE.test(String(u || '').trim());
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    if (!raw || Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
      throw Object.assign(new Error('Permintaan web tidak valid atau terlalu besar.'), { statusCode: 400 });
    }
    try {
      return JSON.parse(raw);
    } catch (e) {
      throw Object.assign(new Error('Format JSON permintaan tidak valid.'), { statusCode: 400 });
    }
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw Object.assign(new Error('Ukuran permintaan melebihi batas 9 MB.'), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) throw Object.assign(new Error('Isi permintaan kosong.'), { statusCode: 400 });
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw Object.assign(new Error('Format JSON permintaan tidak valid.'), { statusCode: 400 });
  }
}

async function proxyToGas(payload, env = process.env, fetchImpl = fetch) {
  const gasUrl = String(env.GAS_WEBAPP_URL || '').trim();
  if (!isValidGasUrl(gasUrl)) {
    throw new Error('Google Service Account belum diatur di Vercel dan GAS_WEBAPP_URL cadangan tidak tersedia.');
  }
  const resp = await fetchImpl(gasUrl, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      fn: payload.fn,
      args: Array.isArray(payload.args) ? payload.args : [],
      token: typeof payload.token === 'string' ? payload.token : '',
      clientId: typeof payload.clientId === 'string' ? payload.clientId : ''
    })
  });
  const text = await resp.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error('Server Apps Script cadangan mengembalikan respons tidak valid (HTTP ' + resp.status + ').');
  }
  if (!parsed || parsed.ok !== true) {
    const err = new Error(parsed?.error || ('Server Apps Script cadangan gagal (HTTP ' + resp.status + ').'));
    if (parsed?.authError) err.authError = true;
    throw err;
  }
  return parsed.data;
}

function getCapabilities(env = process.env) {
  const expectedToken = String(env.ZANDILA_WEB_TOKEN || '').trim();
  const geminiDirect = Boolean(getApiKey(env));
  const sheetsDirect = getServiceAccountConfig(env).configured;
  const gasFallback = isValidGasUrl(env.GAS_WEBAPP_URL);
  return {
    expectedToken,
    hasTokenConfigured: expectedToken.length >= 12,
    geminiDirect,
    sheetsDirect,
    nativeMode: geminiDirect && sheetsDirect,
    gasFallback
  };
}

async function handleRpc(body, env = process.env, fetchImpl = fetch) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Struktur permintaan tidak valid.' };
  }
  const fn = String(body.fn || '').trim();
  const args = Array.isArray(body.args) ? body.args : [];
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const rawCid = typeof body.clientId === 'string' ? body.clientId.trim() : '';
  const clientId = /^[A-Za-z0-9_-]{8,64}$/.test(rawCid) ? rawCid : crypto.randomUUID().replace(/-/g, '');

  if (!ALLOWED_FNS.has(fn)) {
    return { ok: false, error: 'Endpoint web tidak dikenali.' };
  }

  const cap = getCapabilities(env);
  const standaloneAiOnly = cap.geminiDirect && !cap.sheetsDirect && !cap.gasFallback && !cap.hasTokenConfigured;
  let isOwner = false;
  if (token && !standaloneAiOnly) {
    if (!cap.hasTokenConfigured) {
      return {
        ok: false,
        authError: true,
        error: 'ZANDILA_WEB_TOKEN belum diatur di Vercel Environment Variables. Tambahkan token pemilik (minimal 12 karakter) di pengaturan Vercel lalu redeploy.'
      };
    }
    if (!tokensMatch(token, cap.expectedToken)) {
      return {
        ok: false,
        authError: true,
        error: 'Token pemilik tidak cocok. Periksa kembali ZANDILA_WEB_TOKEN di Vercel Environment Variables.'
      };
    }
    isOwner = true;
  }

  try {
    let data;
    switch (fn) {
      case 'pingWebZandila': {
        data = {
          ok: true,
          version: 36,
          engine: 'vercel-api',
          nativeMode: cap.nativeMode,
          owner: isOwner,
          hasTokenConfigured: cap.hasTokenConfigured,
          geminiDirect: cap.geminiDirect,
          sheetsDirect: cap.sheetsDirect,
          gasFallback: cap.gasFallback
        };
        break;
      }

      case 'statusZandilaV36':
      case 'statusOperatorV8': {
        const chatModel = cleanModelId(env.GEMINI_CHAT_MODEL || env.GEMINI_MODEL || DEFAULT_MODELS[0].id);
        const deepModel = cleanModelId(env.GEMINI_DEEP_MODEL || DEFAULT_MODELS[1].id);
        const operatorEnabled = isOwner && (cap.sheetsDirect || cap.gasFallback);
        data = {
          version: 36,
          engine: 'vercel-api',
          nativeMode: cap.nativeMode,
          session: crypto.randomUUID(),
          owner: isOwner,
          operatorEnabled,
          allowed: operatorEnabled,
          ready: operatorEnabled,
          geminiDirect: cap.geminiDirect,
          sheetsDirect: cap.sheetsDirect,
          gasFallback: cap.gasFallback,
          models: DEFAULT_MODELS,
          defaultModel: chatModel,
          chatModel,
          deepModel,
          thinkingLevels: ['low', 'medium', 'high', 'max'],
          ttsVoices: TTS_VOICES
        };
        break;
      }

      case 'tokenSuaraLiveV36': {
        if (cap.geminiDirect) {
          data = await mintLiveToken({ voice: args[0]?.voice, owner: isOwner }, env, fetchImpl);
        } else if (cap.gasFallback) {
          data = await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        } else {
          throw new Error('GEMINI_API_KEY belum diatur di Vercel Environment Variables untuk mengaktifkan mode suara live.');
        }
        break;
      }

      case 'suaraZandilaV36': {
        if (cap.geminiDirect) {
          data = await synthesizeTts(args[0] || {}, env, fetchImpl);
        } else if (cap.gasFallback) {
          data = await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        } else {
          throw new Error('GEMINI_API_KEY belum diatur di Vercel Environment Variables untuk suara AI.');
        }
        break;
      }

      case 'laporFeedbackV36': {
        const fb = (args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) ? args[0] : {};
        const message = String(fb.message || '').trim().slice(0, 1200);
        if (!message) throw new Error('Isi laporan atau saran masih kosong.');
        const entry = {
          id: 'FB-' + Date.now().toString(36).toUpperCase(),
          category: String(fb.category || 'Bug / Error').trim().slice(0, 40),
          message,
          context: String(fb.context || '').trim().slice(0, 500),
          device: String(fb.device || '').trim().slice(0, 120)
        };
        if (cap.sheetsDirect) {
          const saved = await appendFeedbackRow(entry, env, fetchImpl);
          data = { ok: true, id: entry.id, ...saved };
        } else {
          data = { ok: true, id: entry.id, savedToSheet: false, localOnly: true };
        }
        break;
      }

      case 'dashboardZandila': {
        if (cap.sheetsDirect) {
          const catalog = await readCatalog(env, fetchImpl);
          data = buildDashboard(catalog);
        } else if (cap.gasFallback) {
          data = await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        } else {
          throw new Error('Google Service Account (GOOGLE_SERVICE_ACCOUNT_JSON) dan ZANDILA_SPREADSHEET_ID belum diatur di Vercel.');
        }
        break;
      }

      case 'tanyaZandila': {
        const reqObj = (args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) ? args[0] : {};
        const qStr = String(reqObj.question || '').trim();
        const isAttachmentFlow = Boolean(reqObj.attachment || reqObj.ref353 || reqObj.explicit === 'document');
        const isReadNota = /\b(?:rekap|riwayat|cek|lihat|tampilkan)\s+nota\b/i.test(qStr);
        const isWriteIntent = WRITE_INTENT_RE.test(qStr) && !isReadNota;

        if (isAttachmentFlow) {
          if (cap.geminiDirect) {
            data = await analyzeAttachmentNative(reqObj, isOwner, env, fetchImpl);
          } else if (cap.gasFallback) {
            data = await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
          } else {
            throw new Error('GEMINI_API_KEY belum diatur di Vercel Environment Variables untuk analisis lampiran.');
          }
          break;
        }

        if (isWriteIntent) {
          if (!isOwner) {
            return {
              ok: true,
              data: {
                requestId: reqObj.requestId || '',
                conversationId: reqObj.conversationId || '',
                revision: Number.isSafeInteger(reqObj.revision) ? reqObj.revision : 0,
                title: 'Akses terbatas',
                summary: 'Pencatatan atau perubahan stok hanya dapat dilakukan oleh akun pemilik terverifikasi melalui pratinjau dan konfirmasi.',
                headers: [],
                rows: [],
                totalRows: 0,
                noContext: true,
                routeMode: 'Vercel API · kontrol akses'
              }
            };
          }
          if (cap.sheetsDirect) {
            return {
              ok: true,
              data: {
                requestId: reqObj.requestId || '',
                conversationId: reqObj.conversationId || '',
                revision: Number.isSafeInteger(reqObj.revision) ? reqObj.revision : 0,
                title: 'Gunakan alur Draf Transaksi',
                summary: 'Untuk keamanan pencatatan Google Sheets, kirim lewat format INPUT V8 atau tombol draf transaksi agar melewati tahap pratinjau dan konfirmasi pemilik terlebih dahulu.',
                headers: [],
                rows: [],
                totalRows: 0,
                general: true,
                routeMode: 'Vercel API · pengaman tulis'
              }
            };
          }
          if (cap.gasFallback) {
            data = await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
            break;
          }
          throw new Error('Google Service Account belum diatur di Vercel.');
        }

        if (reqObj.work353 === true && cap.geminiDirect) {
          const t0 = Date.now();
          const g = await generateText({
            system: 'Kamu adalah asisten kerja Zandila AI. Jawab dalam bahasa Indonesia secara konkret untuk analisis, penulisan, perencanaan, dan ide. Jangan mengaku mengubah data Google Sheets dan jangan mengarang stok atau harga.',
            prompt: qStr || 'Halo',
            modelId: reqObj.modelId,
            thinking: reqObj.thinking || 'medium',
            maxOutputTokens: 2048
          }, env, fetchImpl);
          data = {
            requestId: reqObj.requestId || '',
            conversationId: reqObj.conversationId || '',
            revision: Number.isSafeInteger(reqObj.revision) ? reqObj.revision : 0,
            general: true,
            mode353: 'work',
            title: 'Bantu kerja',
            summary: g.text,
            narrative: g.text,
            headers: [],
            rows: [],
            totalRows: 0,
            source: 'Pesan di percakapan kerja',
            routeMode: 'Vercel API · ' + g.model + ' (' + (Date.now() - t0) + ' ms)',
            explain: { models: g.attempts, ms: Date.now() - t0, engine: 'vercel-api' }
          };
          break;
        }

        if (cap.sheetsDirect) {
          data = await queryInventoryDirect(reqObj, isOwner, env, fetchImpl);
        } else if (cap.geminiDirect) {
          // Pure AI Assistant mode (works cleanly even when Google Sheets database is removed!)
          const t0 = Date.now();
          const memTxt = typeof reqObj.storeMemory === 'string' ? reqObj.storeMemory.trim().slice(0, 800) : '';
          const histRaw = Array.isArray(reqObj.recentHistory) ? reqObj.recentHistory.slice(-6) : [];
          const histLines = histRaw
            .filter(h => h && typeof h.text === 'string' && h.text.trim())
            .map(h => (h.role === 'user' ? 'Pengguna: ' : 'Zandila AI: ') + h.text.replace(/\s+/g, ' ').trim().slice(0, 280));
          const userPrompt = [
            memTxt ? ('Catatan preferensi pengguna:\n' + memTxt) : '',
            histLines.length ? ('Konteks singkat percakapan terakhir:\n' + histLines.join('\n')) : '',
            (histLines.length || memTxt) ? ('Pertanyaan terbaru:\n' + (qStr || 'Halo')) : (qStr || 'Halo')
          ].filter(Boolean).join('\n\n');
          const g = await generateText({
            system: 'Kamu adalah Zandila AI, asisten pribadi cerdas dengan penalaran tajam dan terstruktur dalam bahasa Indonesia. Saat ini mode AI mandiri aktif tanpa koneksi database eksternal, jadi jawab pertanyaan umum, analisis, penulisan, strategi, latihan soal, dan diskusi secara langsung. Jangan mengarang angka stok toko.',
            prompt: userPrompt,
            modelId: reqObj.modelId,
            thinking: reqObj.thinking || 'medium',
            maxOutputTokens: 1536
          }, env, fetchImpl);
          data = {
            requestId: reqObj.requestId || '',
            conversationId: reqObj.conversationId || '',
            revision: Number.isSafeInteger(reqObj.revision) ? reqObj.revision : 0,
            general: true,
            title: 'Zandila AI',
            summary: g.text,
            narrative: g.text,
            headers: [],
            rows: [],
            totalRows: 0,
            source: 'Zandila AI · Mode Mandiri',
            routeMode: 'Vercel API · ' + g.model + ' (' + (Date.now() - t0) + ' ms)',
            explain: { models: g.attempts, ms: Date.now() - t0, engine: 'vercel-api' }
          };
        } else if (cap.gasFallback) {
          data = await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        } else {
          throw new Error('Google Service Account (GOOGLE_SERVICE_ACCOUNT_JSON) dan ZANDILA_SPREADSHEET_ID belum diatur di Vercel Environment Variables.');
        }
        break;
      }

      case 'buatDraftOperatorV8': {
        if (!isOwner) return { ok: false, authError: true, error: 'Akses ditolak. Fitur operator hanya untuk pemilik terverifikasi.' };
        data = cap.sheetsDirect
          ? await buatDraftOperatorNative(args[0] || {}, env, fetchImpl)
          : await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        break;
      }

      case 'draftAdminV14': {
        if (!isOwner) return { ok: false, authError: true, error: 'Akses ditolak. Fitur admin hanya untuk pemilik terverifikasi.' };
        data = cap.sheetsDirect
          ? await draftAdminNative(args[0] || {}, env, fetchImpl)
          : await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        break;
      }

      case 'tinjauOperatorV8': {
        if (!isOwner) return { ok: false, authError: true, error: 'Akses ditolak. Fitur operator hanya untuk pemilik terverifikasi.' };
        data = cap.sheetsDirect
          ? await tinjauOperatorNative(args[0] || {}, env, fetchImpl)
          : await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        break;
      }

      case 'simpanOperatorV8': {
        if (!isOwner) return { ok: false, authError: true, error: 'Akses ditolak. Fitur operator hanya untuk pemilik terverifikasi.' };
        data = cap.sheetsDirect
          ? await simpanOperatorNative(args[0] || {}, env, fetchImpl)
          : await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        break;
      }

      case 'inspectSchemaV19': {
        if (!isOwner) return { ok: false, authError: true, error: 'Akses ditolak. Pemeriksaan struktur hanya untuk pemilik terverifikasi.' };
        data = cap.sheetsDirect
          ? await inspectSchemaNative(env, fetchImpl)
          : await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        break;
      }

      case 'diagnoseZandilaV15': {
        if (!isOwner) return { ok: false, authError: true, error: 'Akses ditolak. Diagnostik hanya untuk pemilik terverifikasi.' };
        data = cap.sheetsDirect
          ? await diagnoseZandilaNative(env, fetchImpl)
          : await proxyToGas({ fn, args, token, clientId }, env, fetchImpl);
        break;
      }

      case 'bacaFeedbackV36': {
        if (!isOwner) return { ok: false, authError: true, error: 'Akses ditolak. Daftar feedback hanya untuk pemilik terverifikasi.' };
        const fbReq = (args[0] && typeof args[0] === 'object') ? args[0] : {};
        data = await readFeedbackRows(fbReq.limit || 50, env, fetchImpl);
        break;
      }

      default:
        return { ok: false, error: 'Endpoint web tidak dikenali.' };
    }
    return { ok: true, data };
  } catch (err) {
    const out = { ok: false, error: String(err && err.message || err || 'Terjadi kesalahan pada Vercel API.') };
    if (err && err.authError) out.authError = true;
    return out;
  }
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (method === 'GET') {
    const cap = getCapabilities(process.env);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      ok: true,
      engine: 'vercel-api',
      nativeMode: cap.nativeMode,
      version: 36,
      geminiDirect: cap.geminiDirect,
      sheetsDirect: cap.sheetsDirect,
      gasFallback: cap.gasFallback,
      hasTokenConfigured: cap.hasTokenConfigured
    }));
    return;
  }

  if (method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: 'Metode HTTP tidak didukung.' }));
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (e) {
    res.statusCode = e.statusCode || 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: e.message || 'Permintaan tidak valid.' }));
    return;
  }

  const result = await handleRpc(body, process.env, fetch);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(result));
}

handler.handleRpc = handleRpc;
handler.readJsonBody = readJsonBody;
handler.getCapabilities = getCapabilities;

module.exports = handler;
