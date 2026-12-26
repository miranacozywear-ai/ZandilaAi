'use strict';

const { SHEET_NAMES, readCatalog, readOwnerNotas, jakartaToday, norm } = require('./sheets');
const { generateText } = require('./gemini');

const SIZES = ['xxxs', 'xxs', 'xs', 's', 'm', 'l', 'xl', 'xxl', 'xxxl', 'xxxxl', 'std', 'jmb', 'allsize'];
const VOICE_DATA_RE = /\b(?:stok|stop|persediaan|gudang|database|db|sheets?|spreadsheet|legging|leging|lejing|shortpan|shortpen|sorban|tanktop|manset|singlet|celana|kaos|spandek|benang|karet|jarum|minyak|obras|jahit|jait|sku|varian|kategori|\d+\s*(?:kodi|pcs)|habis|menipis|kosong|negatif|opname|restock|restok|produksi|rekap|laporan|ringkasan|briefing|morning\s+brief|kondisi\s+toko|status\s+gudang|nota|faktur|invoice|sojun|daerah|arsip|transaksi|mutasi|riwayat|pengeluaran|pemasukan|terlaris|laku|tren|banding(?:kan)?|selisih|kemarin|omzet|omset|penjualan|harga|modal|barang\s+(?:[\w-]+\s+){0,3}(?:masuk|keluar)|(?:paling\s+banyak|terbanyak)\s+(?:keluar|masuk|terjual)|catat\s+(?:stok|nota|barang)|input\s+(?:stok|nota|barang)|tambah\s+stok|kurang(?:i)?\s+stok|cek\s+(?:data|barang|produk|harga))\b/i;
const PSIKOTES_RE = /\b(?:psikotes|psikotest|deret\s+angka|deret\s+huruf|deret|silogisme|analogi|sinonim|antonim|figural|spasial|tiu|tpa|cpns|bumn|snbt|utbk|latihan\s+soal|kerjakan\s+soal|pecahkan\s+soal|jawab\s+soal|soal\s+logika|soal\s+matematika|soal\s+hitung|hitung(?:lah|kan)?|berapakah\s+angka|angka\s+selanjutnya|pola\s+bilangan|peluang|persamaan|akar\s+kuadrat|logaritma|premis|kesimpulan|pilihan\s+ganda)\b/i;

function isComplexReasoning(q) {
  return /\b(?:banding(?:kan)?|perbandingan|lebih\s+baik|prioritas|strategi|analisis|analisa|hitung(?:kan)?|selisih|kenapa|mengapa|bagaimana|solusi|rekomendasi|saran|mana\s+yang|duluan|prediksi|rencana|evaluasi|kesimpulan)\b/i.test(String(q || ''));
}

function buildMorningBriefing(catalog, baseMeta, t0, storeMemory = '') {
  const today = jakartaToday(0);
  const start7 = jakartaToday(-6);
  const allRows = [...catalog.legging.rows, ...catalog.supplies.rows];
  const emptyRows = allRows.filter(r => r.n === 0);
  const lowRows = allRows.filter(r => r.n > 0 && r.n <= 5).sort((a, b) => a.n - b.n);
  const negRows = allRows.filter(r => r.n < 0);

  const allMoves = [...catalog.legging.moves, ...catalog.supplies.moves];
  const recent7 = allMoves.filter(m => m.d >= start7 && m.d <= today && !m.adjust);
  const out7 = recent7.filter(m => m.kind === 'keluar');
  const in7 = recent7.filter(m => m.kind === 'masuk');

  const rankMap = new Map();
  for (const m of out7) {
    const k = m.p + '|' + m.v + '|' + m.u;
    rankMap.set(k, (rankMap.get(k) || 0) + m.n);
  }
  const topSellers = [...rankMap.entries()]
    .map(([k, qty]) => { const [p, v, u] = k.split('|'); return { p, v, u, qty: Math.round(qty * 100) / 100 }; })
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 3);

  const topUrgent = lowRows.slice(0, 5);
  const priorityItems = topUrgent.length
    ? topUrgent.map(r => r.p + ' ' + r.v + ' (' + r.n + ' ' + r.u + ')').join(', ')
    : emptyRows.slice(0, 3).map(r => r.p + ' ' + r.v + ' (0 ' + r.u + ')').join(', ');

  const parts = [
    'Briefing Pagi ' + today + ': ' + catalog.legging.rows.length + ' varian pakaian & ' + catalog.supplies.rows.length + ' bahan baku aktif.',
    'Kondisi kritis: ' + emptyRows.length + ' habis, ' + lowRows.length + ' menipis (1–5)' + (negRows.length ? ', ' + negRows.length + ' negatif.' : '.'),
    '7 hari terakhir: ' + out7.length + ' transaksi keluar & ' + in7.length + ' masuk.'
  ];
  if (topSellers.length) {
    parts.push('Paling cepat laku: ' + topSellers.map(x => x.p + ' ' + x.v + ' (' + x.qty + ' ' + x.u + ')').join(', ') + '.');
  }
  if (priorityItems) {
    parts.push('Prioritas cek/restock dulu: ' + priorityItems + '.');
  }
  if (storeMemory) {
    parts.push('Catatan memori aktif sudah diperhitungkan.');
  }
  const narrative = parts.join(' ');
  const rows = [
    ...negRows.slice(0, 10).map(r => ['Negatif', r.p, r.v, r.u, r.n, 'Cek opname segera']),
    ...emptyRows.slice(0, 15).map(r => ['Habis (0)', r.p, r.v, r.u, r.n, 'Jadwalkan restock']),
    ...lowRows.slice(0, 15).map(r => ['Menipis', r.p, r.v, r.u, r.n, 'Pantau stok cepat']),
    ...topSellers.map(x => ['Top 7h', x.p, x.v, x.u, x.qty, 'Keluar tercepat 7 hari'])
  ];
  return {
    ...baseMeta,
    title: 'Briefing Pagi Toko Zandila',
    summary: narrative,
    narrative,
    period: start7 + ' s.d. ' + today,
    appliedFilters: 'Ringkasan harian otomatis · 7 hari terakhir',
    headers: ['Status', 'Kategori', 'Warna / Varian', 'Satuan', 'Jumlah', 'Saran'],
    rows,
    totalRows: rows.length,
    routeMode: 'Vercel API · Briefing Pagi (' + (Date.now() - t0) + ' ms)',
    source: SHEET_NAMES.stock + ' & ' + SHEET_NAMES.supplies,
    explain: { ms: Date.now() - t0, engine: 'vercel-api', mode: 'morning-briefing', readAt: catalog.readAt }
  };
}
const VOICE_UNIT_QA_RE = /^(?:1|satu)?\s*(?:kodi|lusin)\s+(?:itu\s+)?berapa\s+pcs(?:\s+ya)?$/i;

function normalizeText(s) {
  return String(s || '').trim()
    .replace(/\bcek\s+stop\b/gi, 'cek stok')
    .replace(/\b(?:leging|lejing|leggings)\b/gi, 'legging')
    .replace(/\bspandex\b/gi, 'spandek')
    .replace(/\bshort\s*pants?\b/gi, 'shortpan')
    .replace(/\b(?:standard|standar)\b/gi, 'std')
    .replace(/\bjumbo\b/gi, 'jmb')
    .replace(/\b2\s*xl\b/gi, 'xxl')
    .replace(/\b3\s*xl\b/gi, 'xxxl')
    .replace(/\b4\s*xl\b/gi, 'xxxxl')
    .replace(/\bjahit\b/gi, 'jait')
    .replace(/\bcokelat\b/gi, 'coklat')
    .replace(/\bmarun\b/gi, 'maroon')
    .replace(/\btosca\b/gi, 'toska')
    .replace(/\bmoka\b/gi, 'mocca')
    .replace(/\bkrem\b/gi, 'cream')
    .replace(/\bitem\b/gi, 'hitam')
    .replace(/\bmao\b/gi, 'mau')
    .replace(/\b(?:skrg|skg)\b/gi, 'sekarang')
    .replace(/\b(?:smua|smw)\b/gi, 'semua')
    .replace(/\bbrg\b/gi, 'barang')
    .replace(/\b(?:kluar|klr)\b/gi, 'keluar')
    .replace(/\bmsk\b/gi, 'masuk')
    .replace(/\bhbs\b/gi, 'habis')
    .replace(/\bksg\b/gi, 'kosong')
    .replace(/\bbln\b/gi, 'bulan')
    .replace(/\bmgg\b/gi, 'minggu')
    .replace(/\bhr\b/gi, 'hari')
    .replace(/\bdi\s+bawah\b/gi, 'dibawah')
    .replace(/\bdi\s+atas\b/gi, 'diatas')
    .replace(/\bsatu\s+set\b/gi, '1 set')
    .replace(/\b(hitam|putih|merah|biru|navy|hijau|army|kuning|coklat|maroon|ungu|pink|fanta|cream|abu|silver|misty|mocca|toska|benang|legging|karet|jarum|tanktop|manset|singlet|tabel|riwayat|mutasi|keluar|masuk)nya\b/gi, '$1')
    .replace(/\babu2\b/gi, 'abu');
}

function tokenize(s) {
  return norm(normalizeText(s))
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function classifyVoiceFast(raw) {
  const clean = String(raw || '').toLowerCase().replace(/[!?.,…]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || clean.replace(/[^a-z0-9]/gi, '').length < 2) return { route: 'ignore', quickReply: 'Oke.' };
  if (/^(?:eh+|hm+|hmm+|mmm+|uh+|um+|anu+|aaa+|eee+)$/i.test(clean)) return { route: 'ignore', quickReply: 'Oke.' };
  if (!VOICE_UNIT_QA_RE.test(clean) && VOICE_DATA_RE.test(clean)) return { route: 'data' };
  if (/^(?:(?:halo|hallo|hello|hai|hi|hey|hei)(?:\s+(?:zandila|zandila\s+ai|ai|kak|bro|min|bos))?|(?:selamat\s+)?(?:pagi|siang|sore|malam)(?:\s+zandila)?|assalamu\s*'?alaikum(?:\s+zandila)?|apa\s+kabar(?:\s+zandila)?|(?:tes|test|cek\s+suara|tes\s+suara)(?:\s+(?:satu|dua|tiga|1|2|3|suara|mic|mik|zandila))*)$/i.test(clean)) {
    const reply = /assalamu/i.test(clean) ? 'Waalaikumsalam! Aku dengar jelas.'
      : /pagi/i.test(clean) ? 'Selamat pagi! Aku dengar jelas.'
      : /siang/i.test(clean) ? 'Selamat siang! Aku dengar jelas.'
      : /sore/i.test(clean) ? 'Selamat sore! Aku dengar jelas.'
      : /malam/i.test(clean) ? 'Selamat malam! Aku dengar jelas.'
      : /apa\s+kabar/i.test(clean) ? 'Baik, aku dengar jelas! Gimana kabarmu?'
      : /^(?:tes|test|cek\s+suara|tes\s+suara)/i.test(clean) ? 'Suaramu masuk jelas.'
      : 'Halo! Aku dengar jelas.';
    return { route: 'fast', quickReply: reply };
  }
  if (/^(?:makasih|terima\s*kasih|thank\s*you|thanks|tq|makasih\s+ya|makasih\s+banyak|terima\s*kasih\s+banyak)$/i.test(clean)) {
    return { route: 'fast', quickReply: 'Sama-sama!' };
  }
  if (/^(?:nggak\s+ada|gak\s+ada|tidak\s+ada|enggak\s+ada|ga\s+ada|udah|sudah|cukup|nggak|gak|enggak|tidak|belum|skip|batal)(?:\s+(?:pertanyaan|lagi|deh|kok|sih|ya))?$/i.test(clean)) {
    return { route: 'fast', quickReply: 'Oke, siap.' };
  }
  if (/^(?:oke|ok|okay|sip|siap|mantap|baik|iya|ya|yup|betul|benar|bagus|keren)$/i.test(clean)) {
    return { route: 'fast', quickReply: 'Siap.' };
  }
  return { route: 'fast' };
}

function summarizeByUnit(rows, convertTo = '') {
  const map = new Map();
  for (const r of rows) {
    let val = r.n;
    let unit = r.u;
    if (convertTo === 'pcs' && norm(unit) === 'kodi') { val = Math.round(val * 20 * 1e4) / 1e4; unit = 'Pcs'; }
    else if (convertTo === 'kodi' && norm(unit) === 'pcs') { val = Math.round((val / 20) * 1e4) / 1e4; unit = 'Kodi'; }
    map.set(unit, Math.round(((map.get(unit) || 0) + val) * 1e4) / 1e4);
  }
  return [...map.entries()].map(([u, total]) => total.toLocaleString('id-ID') + ' ' + u).join(' · ') || '0';
}

function buildDashboard(catalog) {
  const mkGroup = (ds, source, pack) => {
    const units = new Map();
    for (const r of pack.rows) {
      const unit = r.u;
      const x = units.get(unit) || { unit, total: 0, variants: 0, empty: 0, low: 0, negative: 0 };
      x.total += r.n;
      x.variants++;
      if (r.n === 0) x.empty++;
      else if (r.n < 0) x.negative++;
      else if (r.n <= 5) x.low++;
      units.set(unit, x);
    }
    return {
      dataset: ds,
      source,
      variants: pack.rows.length,
      empty: pack.rows.filter(r => r.n === 0).length,
      low: pack.rows.filter(r => r.n > 0 && r.n <= 5).length,
      negative: pack.rows.filter(r => r.n < 0).length,
      skipped: pack.skipped || 0,
      units: [...units.values()].map(x => ({ ...x, total: Math.round(x.total * 1e4) / 1e4 }))
    };
  };
  const groups = [
    mkGroup('legging', SHEET_NAMES.stock, catalog.legging),
    mkGroup('supplies', SHEET_NAMES.supplies, catalog.supplies)
  ];
  const zeroTotal = groups.reduce((a, g) => a + g.empty, 0);
  const lowTotal = groups.reduce((a, g) => a + g.low, 0);
  return {
    groups,
    readAt: catalog.readAt,
    engine: 'vercel-api',
    summary: groups[0].variants + ' varian pakaian · ' + groups[1].variants + ' bahan baku · ' + zeroTotal + ' habis · ' + lowTotal + ' menipis.'
  };
}

function detectDataset(tokens, rawQ, reqDataset) {
  if (reqDataset === 'supplies' || reqDataset === 'legging') return reqDataset;
  const hasSupplyWord = tokens.some(w => ['benang', 'karet', 'obras', 'jait', 'minyak', 'label', 'bahan', 'baku', 'plastik', 'jarum', 'karton', 'lakban'].includes(w));
  const hasClothingWord = tokens.some(w => ['legging', 'shortpan', 'tanktop', 'manset', 'singlet', 'hamil', 'anak', 'dewasa', 'kaos', 'spandek', 'pakaian', 'baju', 'celana', 'strip'].includes(w) || SIZES.includes(w));
  if (hasSupplyWord && !hasClothingWord) return 'supplies';
  if (hasClothingWord && !hasSupplyWord) return 'legging';
  if (hasSupplyWord && hasClothingWord) return 'all';
  return 'all';
}

const QUERY_STOP_WORDS = new Set([
  'cek', 'cekkan', 'cekin', 'ngecek', 'periksa', 'periksain', 'stok', 'stoknya', 'persediaan', 'sisa', 'tersisa', 'tersedia', 'ready',
  'berapa', 'brp', 'brapa', 'dong', 'ya', 'yaa', 'yah', 'yuk', 'yang', 'yg', 'di', 'ke', 'dari', 'dan', 'atau', 'sama', 'untuk', 'buat', 'tolong', 'tolongin', 'bantu', 'bantuin', 'plis', 'please',
  'tampilkan', 'tampilin', 'tunjukkan', 'tunjukin', 'lihat', 'lihatin', 'liat', 'liatin', 'kasih', 'kasihin', 'cari', 'carikan', 'cariin', 'buka', 'bukain', 'munculin',
  'sebut', 'sebutkan', 'sebutin', 'jelaskan', 'jelasin', 'hitung', 'hitungkan', 'hitungin', 'tau', 'tahu', 'tanya', 'nanya', 'kirim', 'kirimkan', 'kirimin',
  'ada', 'adakah', 'apakah', 'gak', 'nggak', 'tidak', 'semua', 'semuanya', 'seluruh', 'total', 'jumlah', 'barang', 'barangnya',
  'produk', 'produknya', 'varian', 'variannya', 'warna', 'warnanya', 'ukuran', 'ukurannya', 'habis',
  'kosong', 'menipis', 'rendah', 'negatif', 'minus', 'kodi', 'pcs', 'dalam', 'satuan', 'ubah', 'konversi',
  'zandila', 'zandila', 'ai', 'toko', 'gudang', 'hari', 'ini', 'itu', 'sekarang', 'saat', 'terbaru', 'update', 'live',
  'bahan', 'baku', 'pakaian', 'shortpan', 'dibawah', 'kurang', 'lebih', 'diatas',
  'per', 'kategori', 'jenis', 'grup', 'kelompok', 'bagian', 'tiap', 'setiap', 'masing',
  'nol', '0', 'estimasi', 'restock', 'restok', 'keluar', 'masuk', 'mutasi', 'riwayat', 'catatan', 'histori', 'history',
  'log', 'transaksi', 'pergerakan', 'arus', 'paling', 'banyak', 'terlaris', 'terbanyak',
  'minggu', 'seminggu', 'bulan', 'sebulan', 'tahun', 'setahun', 'sehari', 'kemarin', 'lalu', 'terakhir', 'periode', 'tanggal', 'tgl', 'waktu', 'selama', 'sejak', 'mulai', 'sampai', 'hingga', 'antara', 'sekitar',
  'januari', 'jan', 'februari', 'feb', 'maret', 'mar', 'april', 'apr', 'mei', 'juni', 'jun', 'juli', 'jul',
  'agustus', 'agt', 'agu', 'september', 'sep', 'oktober', 'okt', 'november', 'nov', 'desember', 'des',
  'data', 'datanya', 'database', 'db', 'sheets', 'sheet', 'spreadsheet', 'tab', 'isi', 'asli',
  'daftar', 'list', 'tabel', 'rekap', 'laporan', 'ringkasan', 'info', 'informasi', 'rincian', 'detail',
  'lengkap', 'keseluruhan', 'selengkapnya', 'coba', 'mau', 'mao', 'mo', 'mw', 'ingin', 'pengen', 'pengin', 'pingin', 'pgn', 'butuh', 'perlu', 'minta', 'bisa', 'dapat', 'boleh', 'mampu',
  'aja', 'aj', 'saja', 'doang', 'doank', 'hanya', 'cuma', 'cuman', 'cma', 'khusus', 'lain', 'lainnya', 'selain', 'nih', 'ni', 'deh', 'tuh', 'tu', 'kok', 'ko', 'koq', 'mah', 'lah', 'kah', 'lho', 'loh', 'bgt', 'bgd', 'banget', 'sekali',
  'sih', 'si', 'kan', 'kn', 'gua', 'gue', 'gw', 'aku', 'saya', 'lu', 'lo', 'kamu', 'anda', 'kita', 'kami', 'kak', 'bang', 'bro', 'bos', 'min', 'sis', 'gan', 'mas', 'mba', 'mbak',
  'nya', 'masih', 'tinggal', 'punya', 'gimana', 'gmn', 'gmna', 'bagaimana', 'kenapa', 'knapa', 'knp', 'mengapa', 'beda', 'perbedaan', 'selisih', 'sesuai', 'cocok', 'sudah', 'udah', 'udh', 'sdh', 'belum', 'blm', 'lagi', 'lg', 'dulu', 'terus', 'kalo', 'kalau', 'emang', 'emg', 'memang', 'dengan', 'dgn', 'tanpa', 'pake', 'pakai', 'tapi', 'tp', 'tpi', 'padahal', 'karena', 'krn', 'soalnya', 'ga', 'gk', 'ngga', 'tdk', 'utk', 'bener', 'bnr', 'salah', 'error', 'eror', 'gagal', 'hasil', 'hasilnya',
  'apa', 'mana', 'tadi', 'baru', 'barusan', 'tercatat', 'catat', 'gitu', 'gini', 'soal', 'tentang', 'mengenai', 'terkait',
  ...SIZES
]);

function getExtraQueryWords(qTokens, knownColors, materials, groups, extraStop = []) {
  const stop = new Set([...QUERY_STOP_WORDS, ...materials, ...groups, ...extraStop]);
  const colorWordSet = new Set(knownColors.flatMap(c => tokenize(c)));
  return qTokens.filter(w => !stop.has(w) && !colorWordSet.has(w) && !/^\d+$/.test(w));
}

function buildRowScore(row, qTokens, knownColors, sizes, materials, groups, extraStop = []) {
  const pTokens = new Set(tokenize(row.p));
  const vTokens = new Set(tokenize(row.v));
  const gTokens = new Set(tokenize(row.g));
  const allTokens = new Set([...pTokens, ...vTokens, ...gTokens]);

  // Strict size check when size requested
  if (sizes.length) {
    const hitSize = sizes.some(sz => pTokens.has(sz) || gTokens.has(sz));
    if (!hitSize) return false;
  }
  if (materials.length) {
    const hitMat = materials.some(m => pTokens.has(m) || gTokens.has(m));
    if (!hitMat) return false;
  }
  if (groups.length) {
    const hitGrp = groups.some(g => pTokens.has(g) || gTokens.has(g));
    if (!hitGrp) return false;
  }
  if (knownColors.length) {
    const hitCol = knownColors.some(c => {
      const ct = tokenize(c);
      return ct.every(w => vTokens.has(w));
    });
    if (!hitCol) return false;
  }

  // Remaining meaningful filter words (e.g., "obras", "jait", "besar", "kecil", "benang", "karet")
  const extraWords = getExtraQueryWords(qTokens, knownColors, materials, groups, extraStop);
  if (extraWords.length) {
    const allMatch = extraWords.every(w => allTokens.has(w) || [...allTokens].some(t => t.startsWith(w) && w.length >= 3));
    if (!allMatch) return false;
  }
  return true;
}

function isCreatorQuestion(q) {
  const s = norm(q).replace(/[!?.,]+/g, ' ').trim();
  if (!s) return false;
  if (/\b(?:adam putra aryadi|adam aryadi)\b/.test(s) && /\b(?:siapa|profil|foto|gambar|kenal|developer|pembuat|creator|tentang)\b/.test(s)) return true;
  if (/\b(?:penciptamu|pembuatmu|membuatmu|menciptakanmu|mengembangkanmu|developermu|kreatormu)\b/.test(s)) return true;
  const target = /\b(?:zandila|zandila|copilot|chatbot|ai|sistem|aplikasi|asisten|kamu|anda|lu|lo|ente|you|your|this)\b|\b(?:sistemmu|aimu|aplikasimu|chatbotmu)\b/.test(s);
  const creator = /\b(?:siapa|who|profil|foto|gambar|tunjuk\w*|lihat\w*|kenal\w*|tentang|about|nama)\b/.test(s) && /\b(?:buat\w*|membuat\w*|dibuat\w*|bikin\w*|cipta\w*|menciptakan\w*|mengembangkan\w*|dikembangkan\w*|pencipta\w*|pembuat\w*|kembang\w*|pengembang\w*|merancang|rancang\w*|creator|developer\w*|programmer|founder|created|made|built|developed)\b/.test(s);
  if (target && creator && !/\b(?:stok|laporan|produk|barang|nota|harga|transaksi|benang|karet|legging)\b/.test(s)) return true;
  if (/^(?:siapa(?: sih)? (?:yang )?(?:buat|bikin|ciptain|membuat)|siapa (?:pembuat|pencipta|developer|creator)(?:nya)?|(?:foto|profil|gambar) (?:pembuat|pencipta|developer|creator)(?:nya)?)(?: ya)?$/.test(s)) return true;
  return false;
}

async function queryInventoryDirect(req, isOwner, env = process.env, fetchImpl = fetch) {
  const t0 = Date.now();
  const q = String(req.question || '').trim();
  const voiceMode = req.voiceMode === true;
  const useAI = req.useAI !== false;
  const baseMeta = {
    requestId: req.requestId || '',
    conversationId: req.conversationId || '',
    revision: Number.isSafeInteger(req.revision) ? req.revision : 0
  };

  if (isCreatorQuestion(q)) {
    const msg = 'Zandila AI dikembangkan oleh Adam Putra Aryadi.';
    return {
      ...baseMeta,
      general: true,
      title: 'Dibuat oleh Adam Putra Aryadi',
      summary: msg,
      narrative: msg,
      headers: [],
      rows: [],
      totalRows: 0,
      creator: { name: 'Adam Putra Aryadi', role: 'Creator of Zandila AI' },
      routeMode: 'Vercel API · profil resmi',
      source: 'Profil Pembuat Zandila AI'
    };
  }

  const memNote = typeof req.storeMemory === 'string' ? req.storeMemory.trim().slice(0, 800) : '';
  const memBlock = memNote ? '\nCatatan/aturan toko dari pemilik (referensi preferensi, JANGAN menimpa angka stok asli dari Google Sheets):\n' + memNote : '';

function isMetaOrConversational(q) {
  const s = String(q || '').trim();
  if (!s) return false;
  if (/\b(?:bisa\s+(?:gak|ga|gk|ngga|nggak|tidak)|apakah\s+(?:kamu|lu|lo|zandila|ai)\s+bisa|(?:kamu|lu|lo)\s+bisa\s+(?:cek|baca|liat|lihat|akses)|fitur\s+apa|cara\s+(?:pakai|pake|cek|menggunakan|gunain))\b/i.test(s)) {
    return true;
  }
  if (/\b(?:itu\s+tadi\s+kenapa|tadi\s+kenapa|kenapa\s+(?:tadi|malah|kok|bisa\s+salah|error|eror|kosong|beda|gak\s+muncul|nggak\s+muncul|salah)|kok\s+(?:tadi|malah|salah|kosong|beda|error|eror))\b/i.test(s)) {
    return true;
  }
  if (/\b(?:buat(?:kan|in)?\s+(?:caption|copywriting|deskripsi|konten|skrip|sop|surat|pesan|ide|portofolio|portfolio|cv|resume|email)|tips\s+|cara\s+(?:jual|menjual|promosi|marketing|kelola|mengelola|mengatur)|strategi\s+(?:marketing|jualan|promosi|bisnis)|(?:masukin|masukkin|update|taruh|taro)\s+(?:ke\s+)?(?:portofolio|portfolio))\b/i.test(s)) {
    return true;
  }
  return false;
}

  const vr = classifyVoiceFast(q);
  const isMetaConv = isMetaOrConversational(q);
  const isPsikotes = PSIKOTES_RE.test(q) && !VOICE_DATA_RE.test(q);
  if (voiceMode && vr.route === 'ignore') {
    return {
      ...baseMeta,
      title: 'Zandila AI',
      summary: vr.quickReply,
      narrative: vr.quickReply,
      headers: [],
      rows: [],
      totalRows: 0,
      general: true,
      routeMode: 'Vercel API · jalur cepat',
      source: 'Percakapan suara · jalur cepat'
    };
  }
  if ((vr.route === 'fast' && vr.quickReply) && !isPsikotes && !isMetaConv) {
    const reply = voiceMode ? vr.quickReply : 'Halo! Saya Zandila AI, siap bantu cek stok gudang, mutasi barang, analisis bisnis, obrolan bebas, atau latihan soal psikotes. Ada yang mau ditanyakan?';
    return {
      ...baseMeta,
      title: 'Zandila AI',
      summary: reply,
      narrative: reply,
      headers: [],
      rows: [],
      totalRows: 0,
      general: true,
      routeMode: 'Vercel API · jalur cepat',
      source: voiceMode ? 'Percakapan suara · jalur cepat' : 'Obrolan umum · Zandila AI'
    };
  }
  if (vr.route === 'fast' || isPsikotes || (isMetaConv && useAI)) {
    if (!useAI) {
      return { ...baseMeta, title: 'Zandila AI', summary: 'Aktifkan mode AI Gemini untuk obrolan umum dan latihan soal.', headers: [], rows: [], totalRows: 0, general: true, routeMode: 'Vercel API · lokal' };
    }
    const complex = isPsikotes || isMetaConv || isComplexReasoning(q);
    // Keep systemInstruction 100% static so Gemini implicit KV prefix cache hits consistently.
    const sysPrompt = isPsikotes
      ? 'Kamu adalah Zandila AI, tutor ahli psikotes, TPA/TIU, logika analitis, deret angka/huruf, silogisme, verbal, dan matematika dalam bahasa Indonesia. ' +
        'ATURAN WAJIB: (1) Bedah pola/rumus/premis soal secara langkah demi langkah dan verifikasi ulang semua hitunganmu sebelum menyimpulkan. ' +
        '(2) Tulis jawaban akhir yang paling tepat secara tegas. ' +
        '(3) Jelaskan singkat mengapa jawaban itu benar (dan kenapa opsi pengecoh salah bila ada pilihan ganda). ' +
        '(4) Tutup dengan 1 tips cepat agar pengguna bisa mengerjakan soal serupa sendiri saat latihan.'
      : 'Kamu adalah Zandila AI, asisten pribadi cerdas dengan penalaran logis tajam dalam bahasa Indonesia yang terhubung ke Google Sheets live Toko Zandila. ' +
        (voiceMode
          ? (complex ? 'Pecah masalah langkah demi langkah secara ringkas, beri alasan logis yang konkret dan saran paling tepat dalam 3-4 kalimat padat.' : 'Jawab langsung dalam 1-2 kalimat singkat tanpa menawarkan menu atau bertanya "ada yang bisa dibantu?".')
          : 'Pahami maksud pertanyaan dan konteks percakapan sebelumnya dengan tajam. Jawab pertanyaan bebas, diskusi, klarifikasi/keluhan, penulisan, ide, atau analisis secara jelas, natural, dan langsung ke inti. Jika status database live disediakan di prompt, gunakan hanya angka faktual tersebut tanpa mengarang angka baru.');
    let liveStatusLine = '';
    if (isMetaConv && VOICE_DATA_RE.test(q)) {
      try {
        const cat = await readCatalog(env, fetchImpl);
        const dash = buildDashboard(cat);
        const detail = dash.groups.map(g => g.source + ': ' + g.variants + ' varian (' + g.units.map(u => u.total.toLocaleString('id-ID') + ' ' + u.unit).join(' · ') + ')').join(' | ');
        liveStatusLine = 'Status koneksi database Google Sheets live saat ini (dibaca ' + dash.readAt + '): TERHUBUNG · ' + detail + ' · ' + dash.summary;
      } catch (e) {}
    }
    const histRaw = Array.isArray(req.recentHistory) ? req.recentHistory.slice(-6) : [];
    const histLines = histRaw
      .filter(h => h && typeof h.text === 'string' && h.text.trim())
      .map(h => (h.role === 'user' ? 'Pengguna: ' : 'Zandila AI: ') + h.text.replace(/\s+/g, ' ').trim().slice(0, 280));
    const userPrompt = [
      liveStatusLine,
      memNote ? ('Catatan preferensi pengguna:\n' + memNote) : '',
      histLines.length ? ('Konteks singkat percakapan terakhir:\n' + histLines.join('\n')) : '',
      (histLines.length || memNote || liveStatusLine) ? ('Pertanyaan terbaru:\n' + q) : q
    ].filter(Boolean).join('\n\n');
    const g = await generateText({
      system: sysPrompt,
      prompt: userPrompt,
      modelId: req.modelId,
      thinking: isPsikotes ? 'high' : (complex ? (req.thinking || 'medium') : (req.thinking || 'low')),
      maxOutputTokens: isPsikotes ? 8192 : (complex ? 6144 : 4096)
    }, env, fetchImpl);
    return {
      ...baseMeta,
      title: isPsikotes ? 'Pembahasan Soal · Zandila AI' : 'Zandila AI',
      summary: g.text,
      narrative: g.text,
      headers: [],
      rows: [],
      totalRows: 0,
      general: true,
      routeMode: 'Vercel API · ' + g.model + ' (' + (Date.now() - t0) + ' ms)',
      source: isPsikotes ? 'Tutor Psikotes & Penalaran · Gemini' : (isMetaConv ? 'Penalaran & Konteks · Gemini' : 'Obrolan umum · Gemini'),
      explain: { models: g.attempts, ms: Date.now() - t0 }
    };
  }

  // Nota Archive request (Owner-only!)
  if (/\b(?:nota|faktur|invoice|arsip\s+nota|rekap\s+nota)\b/i.test(q)) {
    if (!isOwner) {
      return {
        ...baseMeta,
        title: 'Akses terbatas',
        summary: 'Arsip nota dan nominal hanya tersedia untuk akun pemilik terverifikasi.',
        headers: [],
        rows: [],
        totalRows: 0,
        noContext: true,
        routeMode: 'Vercel API · kontrol akses'
      };
    }
    const { rows: allNotas, missing } = await readOwnerNotas(env, fetchImpl);
    const today = jakartaToday(0);
    const yesterday = jakartaToday(-1);
    const thisMonth = today.slice(0, 7);
    let filtered = allNotas;
    let periodLabel = 'Semua periode';
    if (/hari\s+ini/i.test(q)) { filtered = filtered.filter(n => n.date === today); periodLabel = today; }
    else if (/kemarin/i.test(q)) { filtered = filtered.filter(n => n.date === yesterday); periodLabel = yesterday; }
    else if (/bulan\s+ini/i.test(q)) { filtered = filtered.filter(n => n.date.startsWith(thisMonth)); periodLabel = thisMonth; }
    if (/\bsojun\b/i.test(q)) filtered = filtered.filter(n => n.kind === 'Sojun');
    else if (/\bdaerah\b/i.test(q)) filtered = filtered.filter(n => n.kind === 'Daerah');

    const uniqueKeys = new Set(filtered.filter(n => n.date && n.no !== '—').map(n => n.kind + '|' + n.date + '|' + n.no));
    const totalKodi = Math.round(filtered.reduce((acc, n) => acc + (n.kodi || 0), 0) * 1e4) / 1e4;
    const totalRp = Math.round(filtered.reduce((acc, n) => acc + (n.total || 0), 0));
    const summary = filtered.length
      ? filtered.length + ' baris nota (' + uniqueKeys.size + ' nota unik) · ' + totalKodi.toLocaleString('id-ID') + ' Kodi · Rp ' + totalRp.toLocaleString('id-ID') + '.'
      : 'Tidak ada arsip nota untuk periode ' + periodLabel + '.';
    return {
      ...baseMeta,
      title: 'Riwayat nota tersimpan',
      summary,
      narrative: summary,
      period: periodLabel,
      appliedFilters: 'Arsip nota pemilik · ' + periodLabel,
      headers: ['Tanggal', 'No. Nota', 'Jenis', 'Barang', 'Total Kodi', 'Harga', 'Jumlah', 'Tujuan'],
      rows: filtered.slice(0, 200).map(n => [n.date, n.no, n.kind, n.item, n.kodi ?? '', n.price ?? '', n.total ?? '', n.dest || '']),
      totalRows: filtered.length,
      warning: missing.length ? 'Sheet tidak terbaca: ' + missing.join(', ') : '',
      routeMode: 'Vercel API · Google Sheets langsung (' + (Date.now() - t0) + ' ms)',
      source: 'Arsip Nota Google Sheets'
    };
  }

  // Read live stock + movement logs directly from Google Sheets API v4
  const catalog = await readCatalog(env, fetchImpl);

  // Morning Briefing (JARVIS proactive daily executive summary)
  if (/\b(?:briefing\s+pagi|morning\s+brief|laporan\s+pagi|ringkasan\s+pagi|briefing\s+harian|briefing\s+toko)\b/i.test(q)) {
    return buildMorningBriefing(catalog, baseMeta, t0, memNote);
  }

  const tokens = tokenize(q);
  let dataset = detectDataset(tokens, q, req.dataset);
  const explicitAll = /\b(?:semua\s+(?:stok|barang|data|gudang|db|database)|seluruh\s+(?:stok|barang|gudang)|semuanya|gabung(?:an)?|pakaian\s+dan\s+bahan|(?:yang|yg)\s+lain(?:nya)?|lainnya)\b/i.test(q);
  if (dataset === 'all' && !explicitAll && (req.previousDataset === 'legging' || req.previousDataset === 'supplies')) {
    dataset = req.previousDataset;
  }
  const pool = dataset === 'legging'
    ? catalog.legging.rows
    : dataset === 'supplies'
      ? catalog.supplies.rows
      : [...catalog.legging.rows, ...catalog.supplies.rows];

  const convertTo = /\bdalam\s+pcs\b|\bubah\s+ke\s+pcs\b/i.test(q) ? 'pcs'
    : /\bdalam\s+kodi\b|\bubah\s+ke\s+kodi\b/i.test(q) ? 'kodi' : '';

  // Extract structured attributes from query against actual catalog vocabulary
  const sizes = [...new Set(tokens.filter(t => SIZES.includes(t)))];
  const materials = [...new Set(tokens.filter(t => ['kaos', 'spandek'].includes(t)))];
  const groups = [...new Set(tokens.filter(t => ['anak', 'hamil', 'dewasa'].includes(t)))];
  if (tokens.includes('shortpan')) groups.push('shortpan');

  const categoryTokens = new Set(pool.flatMap(r => tokenize(r.p)));
  const catalogColors = new Map();
  for (const r of pool) {
    const nk = tokenize(r.v).join(' ');
    if (nk && !catalogColors.has(nk)) catalogColors.set(nk, r.v);
  }
  const matchedColors = [];
  const qNormStr = ' ' + tokens.join(' ') + ' ';
  for (const [nk, orig] of catalogColors.entries()) {
    const nkToks = nk.split(' ');
    if (nkToks.every(t => categoryTokens.has(t))) continue;
    if (nk.length >= 3 && qNormStr.includes(' ' + nk + ' ')) matchedColors.push(orig);
  }
  // Single-token partial color match (e.g. "fanta", "hitam", "navy", "abu") — NEVER match category names like "jarum" or "benang"!
  if (!matchedColors.length) {
    for (const tok of tokens) {
      if (tok.length < 3 || categoryTokens.has(tok)) continue;
      for (const [nk, orig] of catalogColors.entries()) {
        if (nk.split(' ').includes(tok)) matchedColors.push(orig);
      }
    }
  }
  const uniqueColors = [...new Set(matchedColors)];

  // Movement ranking / restock projection queries
  const wantsRestock = /\b(?:restock|restok|estimasi|prioritas\s+produksi|hari\s+stok)\b/i.test(q);
  const wantsRanking = /\b(?:terlaris|paling\s+banyak\s+keluar|terbanyak\s+keluar|peringkat)\b/i.test(q);
  const wantsMovement = /\b(?:(?:barang|stok|riwayat|catatan|data|log|yang|yg)?\s*(?:masuk|keluar)|mutasi|pengeluaran|pemasukan|riwayat\s+transaksi)\b/i.test(q);

  // Match whole Google Sheets tab totals when the user refers to the tab broadly
  // (e.g. "cek stok legging", "database stok legging", "stok benang & karet")
  // without specific product sub-filters, so AI totals always match the DB & dashboard.
  const extraStop = [];
  const hasSpecificAttr = sizes.length > 0 || materials.length > 0 || groups.length > 0 || uniqueColors.length > 0;
  const rawExtraWords = getExtraQueryWords(tokens, uniqueColors, materials, groups);
  const strictLeggingOnly = /\b(?:khusus|hanya|cuma|cuman)\s+legging\b/i.test(q);
  if (dataset === 'legging' && !strictLeggingOnly && !hasSpecificAttr && rawExtraWords.length === 1 && rawExtraWords[0] === 'legging') {
    extraStop.push('legging');
  } else if (dataset === 'supplies' && !hasSpecificAttr && rawExtraWords.length === 2 && rawExtraWords.includes('benang') && rawExtraWords.includes('karet')) {
    extraStop.push('benang', 'karet');
  }

  let effectiveTokens = tokens;
  let effectiveExtraStop = [...extraStop];
  let selected = pool.filter(r => buildRowScore(r, effectiveTokens, uniqueColors, sizes, materials, groups, effectiveExtraStop));

  // If 0 rows matched solely because of an unrecognized Indonesian conversational word/typo:
  // 1) Try 1-edit-distance typo correction against real catalog vocabulary for words >= 5 chars (e.g. "benag" -> "benang").
  // 2) If the user specified real catalog attributes/terms, re-filter ignoring non-catalog conversational filler.
  // 3) If the user did NOT name an unknown product right after stok/barang/produk/cari (e.g. "kenapa gua mao cek stok"),
  //    return the full active dataset pool instead of failing with 0 rows.
  if (!selected.length) {
    const vocab = new Set(pool.flatMap(r => [...tokenize(r.p), ...tokenize(r.v), ...tokenize(r.g)]));
    const vocabList = [...vocab].filter(v => v.length >= 4);
    const withinOneEdit = (a, b) => {
      if (Math.abs(a.length - b.length) > 1) return false;
      let i = 0, j = 0, diffs = 0;
      while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { i++; j++; continue; }
        if (++diffs > 1) return false;
        if (a.length > b.length) i++;
        else if (b.length > a.length) j++;
        else { i++; j++; }
      }
      return diffs + (a.length - i) + (b.length - j) <= 1;
    };
    const correctedTokens = tokens.map(w => {
      if (w.length < 5 || QUERY_STOP_WORDS.has(w) || vocab.has(w)) return w;
      const hit = vocabList.find(v => withinOneEdit(w, v));
      return hit || w;
    });
    if (correctedTokens.some((w, idx) => w !== tokens[idx])) {
      const cExtra = getExtraQueryWords(correctedTokens, uniqueColors, materials, groups);
      const cMatch = pool.filter(r => buildRowScore(r, correctedTokens, uniqueColors, sizes, materials, groups, effectiveExtraStop));
      if (cMatch.length) {
        effectiveTokens = correctedTokens;
        selected = cMatch;
      } else {
        const cNonCat = cExtra.filter(w => !vocab.has(w) && !vocabList.some(v => v.startsWith(w) && w.length >= 3));
        const cHasCat = hasSpecificAttr || cExtra.some(w => vocab.has(w) || vocabList.some(v => v.startsWith(w) && w.length >= 3));
        if (cHasCat && cNonCat.length) {
          effectiveTokens = correctedTokens;
          effectiveExtraStop = [...effectiveExtraStop, ...cNonCat];
          selected = pool.filter(r => buildRowScore(r, effectiveTokens, uniqueColors, sizes, materials, groups, effectiveExtraStop));
        }
      }
    }
    if (!selected.length) {
      const nonCatalogWords = rawExtraWords.filter(w => !vocab.has(w) && !vocabList.some(v => v.startsWith(w) && w.length >= 3));
      const hasCatalogTerm = hasSpecificAttr || rawExtraWords.some(w => vocab.has(w) || vocabList.some(v => v.startsWith(w) && w.length >= 3));
      if (hasCatalogTerm && nonCatalogWords.length) {
        effectiveExtraStop = [...effectiveExtraStop, ...nonCatalogWords];
        selected = pool.filter(r => buildRowScore(r, effectiveTokens, uniqueColors, sizes, materials, groups, effectiveExtraStop));
      } else if (!hasCatalogTerm && nonCatalogWords.length) {
        const afterTarget = normalizeText(q).match(/\b(?:stok|barang|produk|varian|cari(?:kan|in)?)\s+([a-z0-9]{3,})\b/i);
        const namedUnknownProduct = Boolean(afterTarget && nonCatalogWords.includes(norm(afterTarget[1])));
        if (!namedUnknownProduct) {
          effectiveExtraStop = [...effectiveExtraStop, ...nonCatalogWords];
          selected = pool.slice();
        }
      }
    }
  }

  // Support multi-item queries in a single sentence (e.g., "cek stok benang obras hitam sama karet besar")
  const splitTarget = q.replace(/\b(?:masuk\s+dan\s+keluar|keluar\s+dan\s+masuk)\b/gi, 'mutasi');
  if (!selected.length && /\b(?:sama|dan|serta|juga)\b|,/i.test(splitTarget)) {
    const parts = splitTarget.split(/\s*(?:,|\b(?:sama|dan|serta|juga)\b)\s*/i).map(s => s.trim()).filter(s => s.length >= 2);
    if (parts.length >= 2) {
      const seen = new Set();
      const unionRows = [];
      for (const part of parts) {
        const pt = tokenize(part);
        if (!pt.length) continue;
        const pDs = detectDataset(pt, part, req.dataset);
        const pPool = pDs === 'legging' ? catalog.legging.rows
          : pDs === 'supplies' ? catalog.supplies.rows
            : [...catalog.legging.rows, ...catalog.supplies.rows];
        const pSizes = [...new Set(pt.filter(t => SIZES.includes(t)))];
        const pMats = [...new Set(pt.filter(t => ['kaos', 'spandek'].includes(t)))];
        const pGrps = [...new Set(pt.filter(t => ['anak', 'hamil', 'dewasa', 'shortpan'].includes(t)))];
        const pCols = [];
        const pStr = ' ' + pt.join(' ') + ' ';
        const pCatColors = new Map();
        for (const r of pPool) {
          const nk = tokenize(r.v).join(' ');
          if (nk && !pCatColors.has(nk)) pCatColors.set(nk, r.v);
        }
        for (const [nk, orig] of pCatColors.entries()) {
          if (nk.length >= 3 && pStr.includes(' ' + nk + ' ')) pCols.push(orig);
        }
        if (!pCols.length) {
          for (const tok of pt) {
            if (tok.length < 3) continue;
            for (const [nk, orig] of pCatColors.entries()) {
              if (nk.split(' ').includes(tok)) pCols.push(orig);
            }
          }
        }
        const sub = pPool.filter(r => buildRowScore(r, pt, [...new Set(pCols)], pSizes, pMats, pGrps));
        if (sub.length === pPool.length) continue; // ignore generic clauses like "mutasi"
        for (const r of sub) {
          const k = r.ds + '|' + r.row;
          if (!seen.has(k)) { seen.add(k); unionRows.push(r); }
        }
      }
      if (unionRows.length) selected = unionRows;
    }
  }

  // Status filters (zero / low / negative / threshold)
  let title = 'Stok saat ini';
  const belowMatch = q.match(/(?:di\s*bawah|kurang\s+dari|<=|<)\s*(\d+(?:[.,]\d+)?)/i);
  const threshold = Number.isFinite(req.threshold) ? req.threshold : (belowMatch ? Number(belowMatch[1].replace(',', '.')) : null);
  if (/\b(?:habis|kosong|stok\s+nol|stok\s+0)\b/i.test(q)) {
    selected = selected.filter(r => r.n === 0);
    title = 'Stok habis (0)';
  } else if (/\b(?:negatif|minus)\b/i.test(q)) {
    selected = selected.filter(r => r.n < 0);
    title = 'Stok negatif';
  } else if (threshold !== null) {
    selected = selected.filter(r => r.n < threshold);
    title = 'Stok di bawah ' + threshold;
  } else if (/\b(?:menipis|stok\s+rendah|hampir\s+habis)\b/i.test(q)) {
    selected = selected.filter(r => r.n > 0 && r.n <= 5);
    title = 'Stok menipis';
  }

  // Movement / Restock mode
  if (wantsRestock || wantsRanking || wantsMovement) {
    const horizonMatch = q.match(/(\d{1,2})\s*hari/i);
    const horizon = horizonMatch ? Math.min(90, Math.max(1, Number(horizonMatch[1]))) : 7;
    const startDay = jakartaToday(-29);
    const endDay = jakartaToday(0);
    const allMoves = dataset === 'legging'
      ? catalog.legging.moves
      : dataset === 'supplies'
        ? catalog.supplies.moves
        : [...catalog.legging.moves, ...catalog.supplies.moves];
    const selKeys = new Set(selected.map(r => r.ds + '|' + norm(r.p) + '|' + norm(r.v)));
    const periodMoves = allMoves.filter(m => m.d >= startDay && m.d <= endDay && selKeys.has(m.ds + '|' + norm(m.p) + '|' + norm(m.v)));

    if (wantsRestock) {
      const outMap = new Map();
      for (const m of periodMoves) {
        if (m.kind === 'keluar' && !m.adjust) {
          const k = m.ds + '|' + norm(m.p) + '|' + norm(m.v);
          outMap.set(k, (outMap.get(k) || 0) + m.n);
        }
      }
      const projRows = [];
      for (const r of selected) {
        const k = r.ds + '|' + norm(r.p) + '|' + norm(r.v);
        const keluar30 = outMap.get(k) || 0;
        if (keluar30 <= 0) continue;
        const avg = Math.round((keluar30 / 30) * 100) / 100;
        const target = Math.round(avg * horizon * 100) / 100;
        const need = Math.max(0, Math.round((target - r.n) * 100) / 100);
        const daysLeft = avg > 0 ? Math.round((r.n / avg) * 10) / 10 : 999;
        projRows.push([r.p, r.v, r.u, r.n, keluar30, avg, target, daysLeft, need]);
      }
      projRows.sort((a, b) => b[8] - a[8] || a[7] - b[7]);
      const urgent = projRows.filter(r => r[8] > 0);
      const summary = projRows.length
        ? 'Proyeksi ' + horizon + ' hari (' + startDay + ' s.d. ' + endDay + '): ' + projRows.length + ' varian memiliki riwayat barang keluar, ' + urgent.length + ' varian butuh tambahan restock.'
        : 'Belum ada riwayat barang keluar operasional pada 30 hari terakhir untuk filter tersebut.';
      return {
        ...baseMeta,
        title: 'Estimasi restock ' + horizon + ' hari',
        summary,
        narrative: summary,
        period: startDay + ' s.d. ' + endDay,
        appliedFilters: 'Dataset: ' + dataset + ' · Horizon ' + horizon + ' hari',
        headers: ['Kategori', 'Warna', 'Satuan', 'Stok akhir', 'Keluar 30h', 'Rata/hari', 'Target ' + horizon + 'h', 'Sisa hari', 'Estimasi tambah'],
        rows: projRows.slice(0, 150),
        totalRows: projRows.length,
        routeMode: 'Vercel API · Google Sheets langsung (' + (Date.now() - t0) + ' ms)',
        source: 'Google Sheets (Master & Log Keluar)'
      };
    }

    if (wantsRanking) {
      const rankMap = new Map();
      for (const m of periodMoves) {
        if (m.kind !== 'keluar' || m.adjust) continue;
        const k = m.p + '|' + m.v + '|' + m.u;
        rankMap.set(k, (rankMap.get(k) || 0) + m.n);
      }
      const ranked = [...rankMap.entries()]
        .map(([k, qty]) => { const [p, v, u] = k.split('|'); return [p, v, u, Math.round(qty * 100) / 100]; })
        .sort((a, b) => b[3] - a[3]);
      const summary = ranked.length
        ? 'Top barang keluar (' + startDay + ' s.d. ' + endDay + '): ' + ranked.slice(0, 3).map(r => r[0] + ' ' + r[1] + ' (' + r[3] + ' ' + r[2] + ')').join(', ') + '.'
        : 'Belum ada barang keluar tercatat pada 30 hari terakhir.';
      return {
        ...baseMeta,
        title: 'Barang paling banyak keluar',
        summary,
        narrative: summary,
        period: startDay + ' s.d. ' + endDay,
        headers: ['Kategori', 'Warna', 'Satuan', 'Total Keluar'],
        rows: ranked.slice(0, 100),
        totalRows: ranked.length,
        routeMode: 'Vercel API · Google Sheets langsung (' + (Date.now() - t0) + ' ms)',
        source: 'Log Barang Keluar Google Sheets'
      };
    }

    if (wantsMovement) {
      let mStart = '';
      let mEnd = '';
      let periodLabel = 'Semua riwayat';
      const monthNames = { januari: 1, jan: 1, februari: 2, feb: 2, maret: 3, mar: 3, april: 4, apr: 4, mei: 5, juni: 6, jun: 6, juli: 7, jul: 7, agustus: 8, agt: 8, agu: 8, september: 9, sep: 9, oktober: 10, okt: 10, november: 11, nov: 11, desember: 12, des: 12 };
      const ymMatch = q.match(/\b(?:bulan\s+(\d{1,2})|(januari|jan|februari|feb|maret|mar|april|apr|mei|juni|jun|juli|jul|agustus|agt|agu|september|sep|oktober|okt|november|nov|desember|des))(?:\s+(\d{4}))?\b/i);
      if (/hari\s+ini/i.test(q)) { mStart = endDay; mEnd = endDay; periodLabel = mStart; }
      else if (/kemarin/i.test(q)) { mStart = jakartaToday(-1); mEnd = jakartaToday(-1); periodLabel = mStart; }
      else if (/minggu\s+ini|7\s*hari|1\s*minggu|seminggu/i.test(q)) { mStart = jakartaToday(-6); mEnd = endDay; periodLabel = mStart + ' s.d. ' + mEnd; }
      else if (/30\s*hari|1\s*bulan|sebulan(?:\s+terakhir)?/i.test(q)) { mStart = startDay; mEnd = endDay; periodLabel = mStart + ' s.d. ' + mEnd; }
      else if (/bulan\s+ini/i.test(q)) { mStart = endDay.slice(0, 7) + '-01'; mEnd = endDay; periodLabel = mStart + ' s.d. ' + mEnd; }
      else if (/bulan\s+lalu/i.test(q)) {
        const [yy, mm] = endDay.split('-').map(Number);
        const d1 = new Date(Date.UTC(yy, mm - 2, 1));
        const d2 = new Date(Date.UTC(yy, mm - 1, 0));
        mStart = d1.toISOString().slice(0, 10);
        mEnd = d2.toISOString().slice(0, 10);
        periodLabel = mStart + ' s.d. ' + mEnd;
      } else if (ymMatch) {
        const mNum = ymMatch[1] ? Number(ymMatch[1]) : monthNames[ymMatch[2].toLowerCase()];
        if (mNum >= 1 && mNum <= 12) {
          const curY = Number(endDay.slice(0, 4));
          const curM = Number(endDay.slice(5, 7));
          const yr = ymMatch[3] ? Number(ymMatch[3]) : (mNum > curM ? curY - 1 : curY);
          const d1 = new Date(Date.UTC(yr, mNum - 1, 1));
          const d2 = new Date(Date.UTC(yr, mNum, 0));
          mStart = d1.toISOString().slice(0, 10);
          mEnd = d2.toISOString().slice(0, 10);
          periodLabel = mStart + ' s.d. ' + mEnd;
        }
      }
      const hasIn = /\b(?:masuk|pemasukan)\b/i.test(q);
      const hasOut = /\b(?:keluar|pengeluaran)\b/i.test(q);
      const kindFilter = hasIn && !hasOut ? 'masuk' : hasOut && !hasIn ? 'keluar' : '';
      const hasProductFilter = selected.length < pool.length;
      const matchesProductAndKind = m => {
        if (kindFilter && m.kind !== kindFilter) return false;
        if (!hasProductFilter) return true;
        return selKeys.has(m.ds + '|' + norm(m.p) + '|' + norm(m.v)) || buildRowScore({ p: m.p, v: m.v, g: '' }, effectiveTokens, uniqueColors, sizes, materials, groups, effectiveExtraStop);
      };
      const allMatchingMoves = allMoves.filter(matchesProductAndKind).sort((a, b) => (b.d > a.d ? 1 : b.d < a.d ? -1 : b.row - a.row));
      const filteredMoves = mStart
        ? allMatchingMoves.filter(m => m.d >= mStart && m.d <= mEnd)
        : allMatchingMoves;
      const inSum = summarizeByUnit(filteredMoves.filter(m => m.kind === 'masuk'), convertTo);
      const outSum = summarizeByUnit(filteredMoves.filter(m => m.kind === 'keluar'), convertTo);
      const actualRange = filteredMoves.length ? (filteredMoves[filteredMoves.length - 1].d + ' s.d. ' + filteredMoves[0].d) : periodLabel;
      const fallbackRangeHint = (!filteredMoves.length && mStart && allMatchingMoves.length)
        ? (' Catatan terakhir di log ada pada ' + allMatchingMoves[allMatchingMoves.length - 1].d + ' s.d. ' + allMatchingMoves[0].d + ' (' + allMatchingMoves.length + ' mutasi).')
        : '';
      const summary = filteredMoves.length
        ? filteredMoves.length + ' mutasi (' + actualRange + ') · ' + (kindFilter === 'keluar' ? 'Total Keluar: ' + outSum : kindFilter === 'masuk' ? 'Total Masuk: ' + inSum : ('Masuk: ' + inSum + ' · Keluar: ' + outSum)) + (mStart ? '.' : '. (Ingin saring periode tertentu? Sebutkan misalnya "bulan 10" atau "7 hari terakhir".)')
        : 'Tidak ada catatan mutasi barang pada periode ' + periodLabel + ' untuk filter tersebut.' + fallbackRangeHint;
      return {
        ...baseMeta,
        dataset,
        title: kindFilter === 'masuk' ? 'Riwayat barang masuk' : kindFilter === 'keluar' ? 'Riwayat barang keluar' : 'Riwayat mutasi barang',
        summary,
        narrative: summary,
        period: actualRange,
        headers: ['Tanggal', 'Kategori', 'Warna', 'Arah', 'Jumlah', 'Satuan'],
        rows: filteredMoves.slice(0, 2000).map(m => [m.d, m.p, m.v, m.kind === 'masuk' ? 'Masuk' : 'Keluar', m.n, m.u]),
        totalRows: filteredMoves.length,
        totalText: kindFilter === 'keluar' ? ('Keluar: ' + outSum) : kindFilter === 'masuk' ? ('Masuk: ' + inSum) : ('Masuk: ' + inSum + ' · Keluar: ' + outSum),
        routeMode: 'Vercel API · Google Sheets langsung (' + (Date.now() - t0) + ' ms)',
        source: 'Log Mutasi Google Sheets'
      };
    }
  }

  // Grouped category summary (e.g., "total seluruh stok per kategori")
  if (/\b(?:per\s+kategori|per\s+produk|tiap\s+kategori|setiap\s+kategori|rekap\s+kategori)\b/i.test(q) && selected.length) {
    const grpMap = new Map();
    for (const r of selected) {
      let val = r.n;
      let unit = r.u;
      if (convertTo === 'pcs' && norm(unit) === 'kodi') { val = Math.round(val * 20 * 1e4) / 1e4; unit = 'Pcs'; }
      else if (convertTo === 'kodi' && norm(unit) === 'pcs') { val = Math.round((val / 20) * 1e4) / 1e4; unit = 'Kodi'; }
      const k = r.p + '|' + unit;
      const cur = grpMap.get(k) || { p: r.p, u: unit, count: 0, total: 0 };
      cur.count++;
      cur.total = Math.round((cur.total + val) * 1e4) / 1e4;
      grpMap.set(k, cur);
    }
    const sortByTotal = /\b(?:terbanyak|terbesar|tertinggi|paling\s+banyak|urut(?:kan)?\s+(?:dari\s+)?(?:terbanyak|terbesar|stok))\b/i.test(q);
    const grpList = [...grpMap.values()];
    if (sortByTotal) grpList.sort((a, b) => b.total - a.total);
    const grpRows = grpList.map(g => [g.p, g.u, g.count, g.total]);
    const totalText = summarizeByUnit(selected, convertTo);
    const summary = grpRows.length + ' kategori (' + selected.length + ' varian) · Total ' + totalText + '.';
    return {
      ...baseMeta,
      dataset,
      title: 'Total stok per kategori',
      summary,
      narrative: summary,
      appliedFilters: 'Dataset: ' + (dataset === 'legging' ? 'Pakaian / Legging' : dataset === 'supplies' ? 'Benang & Karet' : 'Semua') + ' · Dikelompokkan per kategori',
      headers: ['Kategori', 'Satuan', 'Jumlah Varian', 'Total Stok'],
      rows: grpRows,
      totalRows: grpRows.length,
      totalText,
      routeMode: 'Vercel API · Google Sheets langsung (' + (Date.now() - t0) + ' ms)',
      source: 'Google Sheets langsung'
    };
  }

  // Standard Stock Response (preserve Google Sheets category/row order unless user asks to sort by stock)
  if (/\b(?:terbanyak|terbesar|tertinggi|paling\s+banyak|urut(?:kan)?\s+(?:dari\s+)?(?:terbanyak|terbesar))\b/i.test(q)) {
    selected.sort((a, b) => b.n - a.n);
  } else if (/\b(?:terkecil|terendah|paling\s+sedikit|urut(?:kan)?\s+(?:dari\s+)?(?:terkecil|terendah))\b/i.test(q)) {
    selected.sort((a, b) => a.n - b.n);
  }
  const outRows = selected.map(r => {
    let val = r.n;
    let unit = r.u;
    if (convertTo === 'pcs' && norm(unit) === 'kodi') { val = Math.round(val * 20 * 1e4) / 1e4; unit = 'Pcs'; }
    else if (convertTo === 'kodi' && norm(unit) === 'pcs') { val = Math.round((val / 20) * 1e4) / 1e4; unit = 'Kodi'; }
    return [r.p, r.v, unit, val];
  });

  const totalText = summarizeByUnit(selected, convertTo);
  let breakdown = '';
  if (selected.length > 0 && selected.length <= 6) {
    breakdown = ' Rincian: ' + selected.map((r, i) => r.p + ' ' + r.v + ' = ' + outRows[i][3].toLocaleString('id-ID') + ' ' + outRows[i][2]).join('; ') + '.';
  }
  const serverSummary = selected.length
    ? selected.length + ' varian cocok · Total ' + totalText + '.' + breakdown
    : 'Tidak ada varian yang cocok dengan filter tersebut pada data stok saat ini.';

  let narrative = serverSummary;
  let modelUsed = '';
  let attempts = [];
  // Ultra-fast Voice Mode skips second LLM wrap so Gemini Live speaks exact data in < 1s!
  if (useAI && !voiceMode && selected.length > 0) {
    try {
      const complex = isComplexReasoning(q);
      const catMap = new Map();
      for (let i = 0; i < selected.length; i++) {
        const r = selected[i], u = outRows[i][2], val = outRows[i][3];
        const k = r.p + '|' + u;
        const c = catMap.get(k) || { Kategori: r.p, Satuan: u, Varian: 0, Total: 0 };
        c.Varian++;
        c.Total = Math.round((c.Total + val) * 1e4) / 1e4;
        catMap.set(k, c);
      }
      const kategoriSummary = [...catMap.values()];
      const sample = selected.slice(0, complex ? 25 : 15).map((r, i) => ({
        Kategori: r.p, Warna: r.v, Satuan: outRows[i][2], 'Stok akhir': outRows[i][3]
      }));
      const g = await generateText({
        system: 'Kamu Zandila AI, asisten analis inventori dengan penalaran tajam. Buat ringkasan bahasa Indonesia yang natural, langsung, dan akurat HANYA dari angka JSON berikut. Jangan mengarang angka atau menyebut harga bila tidak diberikan. WAJIB sebutkan total keseluruhan dan jumlah kategori dari ringkasan_kategori (JANGAN mengira seluruh data hanya berasal dari contoh_baris pertama). Jika ada 2-4 kategori cocok, sebutkan rincian per kategori. ' +
          (complex ? 'Gunakan struktur ringkas: (1) Data fakta per barang, (2) Analisis perbandingan/hitungan, (3) Kesimpulan & prioritas tindakan konkret (stok 0 = habis, 1-5 = menipis).' : 'Jawab padat dalam 2-3 kalimat.'),
        prompt: JSON.stringify({ pertanyaan: q, total: totalText, total_varian: selected.length, total_kategori: kategoriSummary.length, ringkasan_kategori: kategoriSummary.slice(0, 40), contoh_baris: sample, ...(memNote ? { catatan_toko: memNote } : {}) }),
        modelId: req.modelId,
        thinking: complex ? (req.thinking || 'medium') : (req.thinking || 'low'),
        maxOutputTokens: complex ? 2048 : 1024
      }, env, fetchImpl);
      narrative = g.text;
      modelUsed = g.model;
      attempts = g.attempts;
    } catch (e) {
      // Keep exact server summary cleanly if Gemini is busy
    }
  }

  const ms = Date.now() - t0;
  return {
    ...baseMeta,
    dataset,
    title,
    summary: serverSummary,
    narrative,
    appliedFilters: [
      'Dataset: ' + (dataset === 'supplies' ? 'Benang & Karet' : dataset === 'legging' ? 'Pakaian / Legging' : 'Semua'),
      sizes.length ? 'Ukuran: ' + sizes.join(', ').toUpperCase() : '',
      uniqueColors.length ? 'Warna: ' + uniqueColors.slice(0, 4).join(', ') : '',
      convertTo ? 'Konversi: ' + convertTo.toUpperCase() : ''
    ].filter(Boolean).join(' · '),
    headers: ['Kategori', 'Warna', 'Satuan', 'Stok akhir'],
    rows: outRows.slice(0, 2000),
    totalRows: outRows.length,
    totalText,
    routeMode: 'Vercel API' + (modelUsed ? ' · ' + modelUsed : ' · Google Sheets langsung') + ' (' + ms + ' ms)',
    source: dataset === 'supplies' ? SHEET_NAMES.supplies : dataset === 'legging' ? SHEET_NAMES.stock : (SHEET_NAMES.stock + ' & ' + SHEET_NAMES.supplies),
    explain: { models: attempts, ms, engine: 'vercel-api', readAt: catalog.readAt }
  };
}

module.exports = {
  normalizeText,
  tokenize,
  classifyVoiceFast,
  buildDashboard,
  queryInventoryDirect
};
