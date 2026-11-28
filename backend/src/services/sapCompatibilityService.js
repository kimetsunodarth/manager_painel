import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDataDir } from '../appRoot.js';
import { getSapB1Credentials, getSapB1CredentialsSafe } from '../config/sapB1Credentials.js';
import { fetchSapB1FromSapPortal } from './sapPamCollector.js';

const CACHE_FILE = path.join(getDataDir(), 'sap_b1_cache.json');
const REFRESH_INTERVAL_MS = 3 * 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 15 * 60 * 1000;
const PUBLIC_RELEASES_URL = 'https://help.sap.com/doc/9b776934ab784fc2a18ef55e23eff817/10.0/en-US/index.html?forSiteMap=true';
const PUBLIC_RELEASE_HISTORY_URL = 'https://help.sap.com/doc/9b776934ab784fc2a18ef55e23eff817/10.0/en-US/3e020b15d47b4837988d3fd8e24415dc.html?forSiteMap=true';
const PUBLIC_PRODUCT_URL = 'https://support.sap.com/en/offerings-programs/support-small-medium-enterprises/business-one.html';
const RELEASE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../');
const BASELINE_CANDIDATES = [
  path.join(RELEASE_DIR, 'public', 'sap-compatibility.json'),
  path.join(RELEASE_DIR, 'frontend', 'public', 'sap-compatibility.json'),
];

let cache = readCache();
let state = {
  inProgress: false,
  lastStartedAt: 0,
  lastFinishedAt: 0,
  lastOk: Boolean(cache?.publicCheckedAt),
  lastError: cache?.error || '',
};
let schedulerStarted = false;

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function readBaseline() {
  for (const file of BASELINE_CANDIDATES) {
    const value = readJsonFile(file);
    if (Array.isArray(value?.matrix?.sql_versions) && Array.isArray(value?.matrix?.hana_versions)) return value;
  }
  return { fetchedAt: '', matrix: { sql_versions: [], hana_versions: [], links: [], downloads: [] }, news: [] };
}

function readCache() {
  const saved = readJsonFile(CACHE_FILE);
  if (Array.isArray(saved?.matrix?.sql_versions) && Array.isArray(saved?.matrix?.hana_versions)) return saved;
  return readBaseline();
}

function writeCache(next) {
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true, mode: 0o700 });
  const temp = `${CACHE_FILE}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
  fs.renameSync(temp, CACHE_FILE);
  try { fs.chmodSync(CACHE_FILE, 0o600); } catch {}
  cache = next;
}

function versionNumber(value) {
  return Number(String(value || '').replace(/[^0-9]/g, '')) || 0;
}

function releaseRank(version) {
  const fp = String(version?.fp || '');
  const versionText = String(version?.major || fp);
  const major = versionText.match(/^(\d+)\.(\d+)/);
  const line = major ? Number(major[1]) * 100 + Number(major[2]) : (/^\d{4}$/.test(fp) ? 1000 : 0);
  const patch = /^\d{4}$/.test(fp) ? Number(fp) : Number(fp.match(/(?:PL|SP)\s*(\d+)/i)?.[1] || 0);
  return line * 1_000_000 + patch;
}

const SUMMARY_SCOPE_NOTE = 'Compatibilidade de plataformas consultada no SAP PAM para a linha SAP Business One 10.0; o PAM não segmentou este resumo por Fix Pack.';

function restoreSummarizedRows(matrix, baseline) {
  for (const key of ['sql_versions', 'hana_versions']) {
    const fields = key === 'sql_versions' ? ['windows', 'sql', 'clients'] : ['windows', 'hana_db', 'suse', 'rhel'];
    for (const row of matrix[key] || []) {
      if (!String(row.notes || '').includes(SUMMARY_SCOPE_NOTE)) continue;
      const original = (baseline?.[key] || []).find((item) => String(item.fp) === String(row.fp));
      if (original) {
        const releaseType = row.releaseType;
        Object.assign(row, structuredClone(original));
        if (releaseType) row.releaseType = releaseType;
      } else {
        for (const field of fields) row[field] = [];
        row.notes = String(row.notes).replace(SUMMARY_SCOPE_NOTE, '').trim();
      }
    }
  }
}

function deriveNews(matrix) {
  const releases = ['sql_versions', 'hana_versions'].flatMap((key) =>
    (matrix?.[key] || []).slice(0, 6).map((item) => ({
      fp: String(item.fp || ''),
      platform: key === 'sql_versions' ? 'sql' : 'hana',
      release: item.release || '',
      releaseType: item.releaseType || '',
      windows: item.windows || [],
      sql: item.sql || [],
      hana_db: item.hana_db || [],
      suse: item.suse || [],
    }))
  );
  return releases.sort((a, b) => releaseRank(b) - releaseRank(a)).slice(0, 12);
}

function updateDetectedRelease(matrix, releaseType, fp) {
  for (const key of ['sql_versions', 'hana_versions']) {
    const versions = matrix[key] || (matrix[key] = []);
    let entry = versions.find((row) => String(row.fp) === fp);
    if (!entry) {
      entry = {
        fp,
        release: '',
        releaseType,
        notes: 'Release identificado no SAP Help Portal. Compatibilidade detalhada ainda precisa ser confirmada no PAM.',
      };
      versions.push(entry);
    } else {
      entry.releaseType = releaseType;
    }
    versions.sort((a, b) => releaseRank(b) - releaseRank(a));
    const latest = String(versions[0]?.fp || '');
    for (const row of versions) row.latest = String(row.fp || '') === latest;
  }
}

async function fetchText(url, timeoutMs = 30000) {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': 'Ananim-Manager-SAP-Compatibility/1.0' },
  });
  if (!response.ok) throw new Error(`Fonte SAP respondeu HTTP ${response.status}.`);
  return { text: await response.text(), url: response.url };
}

function parseReleaseHistory(html) {
  const rows = [...String(html || '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  return rows.flatMap(([, row]) => {
    const text = row.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
    const date = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1];
    const release = text.match(/\b(?:Support|Feature) Package\s*\((SP|FP)\)\s*(2\d{2,3})\b/i);
    if (!date || !release) return [];
    return [{ fp: release[2], type: release[1].toUpperCase(), date }];
  }).sort((a, b) => a.date.localeCompare(b.date));
}

function estimateNextRelease(history, sourceUrl) {
  if (history.length < 4) return null;
  const recent = history.slice(-4);
  const dates = recent.map(({ date }) => Date.parse(`${date}T00:00:00Z`));
  const intervals = dates.slice(1).map((date, index) => (date - dates[index]) / 86_400_000);
  const cadenceDays = Math.round(intervals.reduce((sum, days) => sum + days, 0) / intervals.length);
  const estimate = new Date(dates.at(-1) + cadenceDays * 86_400_000);
  const year = estimate.getUTCFullYear();
  const month = estimate.getUTCMonth() + 1;
  const fp = `${String(year).slice(-2)}${String(month).padStart(2, '0')}`;
  return {
    fp,
    type: recent.at(-1).type === 'SP' ? 'FP' : 'SP',
    date: estimate.toISOString().slice(0, 10),
    basedOn: recent,
    sourceUrl,
    note: 'Estimativa pela cadência das atualizações do histórico SAP What’s New. A SAP ainda não anunciou esta data.',
  };
}

async function refreshPublicSources() {
  const [releaseDocs, releaseHistoryDoc, productPage] = await Promise.all([
    fetchText(PUBLIC_RELEASES_URL),
    fetchText(PUBLIC_RELEASE_HISTORY_URL).catch(() => ({ text: '', url: PUBLIC_RELEASE_HISTORY_URL })),
    fetchText(PUBLIC_PRODUCT_URL),
  ]);
  const releaseText = releaseDocs.text.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ');
  const releaseRecords = new Map();
  for (const match of releaseText.matchAll(/\b(FP|SP)\s*(2\d{3})\b/gi)) {
    const type = match[1].toUpperCase();
    const fp = match[2];
    if (versionNumber(fp) >= 2400) releaseRecords.set(fp, type);
  }
  if (!releaseRecords.size) throw new Error('Não foram encontrados releases SAP B1 na fonte pública do SAP Help Portal.');

  const sqlMatrixUrl = productPage.text.match(/https:\/\/help\.sap\.com\/doc\/[^"']+\/latest\/en-US\/B1_Platform_Support_Matrix\.pdf/i)?.[0] || '';
  const hanaMatrixUrl = productPage.text.match(/https:\/\/help\.sap\.com\/doc\/[^"']+\/latest\/en-US\/B1_HANA_Platform_Support_Matrix\.pdf/i)?.[0] || '';
  if (!sqlMatrixUrl || !hanaMatrixUrl) throw new Error('A página SAP não publicou os links das duas matrizes de plataforma.');

  const baseline = readBaseline().matrix;
  const current = structuredClone(cache?.matrix || baseline);
  restoreSummarizedRows(current, baseline);
  for (const [fp, type] of releaseRecords) updateDetectedRelease(current, type, fp);
  const releaseHistory = parseReleaseHistory(releaseHistoryDoc.text);
  current.release_forecast = estimateNextRelease(releaseHistory, releaseHistoryDoc.url) || current.release_forecast || null;
  current.sources = {
    releaseNotes: releaseDocs.url,
    releaseHistory: releaseHistoryDoc.url,
    sqlPlatformMatrix: sqlMatrixUrl,
    hanaPlatformMatrix: hanaMatrixUrl,
    note: 'As matrizes PDF são referências offline; o PAM autenticado é a fonte operacional para a compatibilidade atual.',
  };
  const now = new Date().toISOString();
  return {
    matrix: current,
    news: deriveNews(current),
    publicCheckedAt: now,
    publicReleaseCount: releaseRecords.size,
  };
}

function sanitizedError(error, credentials) {
  let message = String(error?.message || error || 'Falha desconhecida ao consultar a SAP.');
  for (const secret of [credentials?.suser, credentials?.password]) {
    if (secret) message = message.split(secret).join('[redigido]');
  }
  return message.slice(0, 500);
}

function persistAttempt(fields) {
  const next = {
    ...cache,
    ...fields,
    attemptedAt: new Date().toISOString(),
    attemptedAtMs: Date.now(),
  };
  writeCache(next);
}

async function performRefresh(reason) {
  const credentials = getSapB1Credentials();
  let publicData = null;
  try {
    publicData = await refreshPublicSources();
    if (credentials) {
      const full = await fetchSapB1FromSapPortal(credentials, publicData.matrix);
      const now = new Date().toISOString();
      persistAttempt({
        fetchedAt: now,
        fetchedAtMs: Date.now(),
        publicCheckedAt: publicData.publicCheckedAt,
        reason,
        matrix: full.matrix,
        news: full.news,
        error: '',
      });
      state.lastOk = true;
      state.lastError = '';
      return;
    }

    persistAttempt({
      publicCheckedAt: publicData.publicCheckedAt,
      publicReleaseCount: publicData.publicReleaseCount,
      reason: `${reason}:public-only`,
      matrix: publicData.matrix,
      news: publicData.news,
      error: 'PAM não atualizado: configure um S-User SAP para sincronizar a matriz completa.',
    });
    state.lastOk = true;
    state.lastError = '';
  } catch (error) {
    const message = sanitizedError(error, credentials);
    persistAttempt({
      ...(publicData ? { matrix: publicData.matrix, news: publicData.news, publicCheckedAt: publicData.publicCheckedAt } : {}),
      reason: `${reason}:failed`,
      error: message,
    });
    state.lastOk = false;
    state.lastError = message;
    console.error('[SAP B1] Falha na atualização:', message);
  } finally {
    state.inProgress = false;
    state.lastFinishedAt = Date.now();
  }
}

export function getSapCompatibilityMatrix() {
  return structuredClone(cache?.matrix || readBaseline().matrix);
}

export function getSapCompatibilityNews() {
  return structuredClone(cache?.news || deriveNews(cache?.matrix || readBaseline().matrix));
}

export function getSapCompatibilityStatus() {
  const credentialStatus = getSapB1CredentialsSafe();
  return {
    fetchedAt: cache?.fetchedAt || '',
    fetchedAtMs: Number(cache?.fetchedAtMs || 0),
    publicCheckedAt: cache?.publicCheckedAt || '',
    attemptedAt: cache?.attemptedAt || '',
    attemptedAtMs: Number(cache?.attemptedAtMs || 0),
    inProgress: state.inProgress,
    lastOk: state.lastOk,
    lastError: state.lastError || cache?.error || '',
    pamCredentialsConfigured: credentialStatus.configured,
    credentialKeyAvailable: credentialStatus.keyAvailable,
    refreshIntervalMs: REFRESH_INTERVAL_MS,
    refreshMode: credentialStatus.configured ? 'sap-pam' : 'public-only',
  };
}

export function startSapCompatibilityRefresh(reason = 'manual') {
  if (state.inProgress) return { started: false, inProgress: true };
  const now = Date.now();
  if (state.lastStartedAt && now - state.lastStartedAt < 60_000) {
    return { started: false, inProgress: false, retryAfterMs: 60_000 - (now - state.lastStartedAt) };
  }
  state = { ...state, inProgress: true, lastStartedAt: now, lastError: '' };
  setImmediate(() => performRefresh(reason).catch((error) => {
    const message = sanitizedError(error, getSapB1Credentials());
    state = { ...state, inProgress: false, lastFinishedAt: Date.now(), lastOk: false, lastError: message };
    console.error('[SAP B1] Erro não tratado na atualização:', message);
  }));
  return { started: true, inProgress: true };
}

export function startSapCompatibilityScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const interval = Number(process.env.SAPB1_REFRESH_EVERY_HOURS || 3) * 60 * 60 * 1000;
  const checkedAt = Date.parse(cache?.publicCheckedAt || cache?.fetchedAt || '') || 0;
  if (!checkedAt || Date.now() - checkedAt >= interval) {
    setTimeout(() => startSapCompatibilityRefresh('startup'), 15000).unref?.();
  }
  setInterval(() => {
    const timestamp = Date.parse(cache?.publicCheckedAt || cache?.fetchedAt || '') || 0;
    if (!timestamp || Date.now() - timestamp >= interval) startSapCompatibilityRefresh('schedule');
  }, Math.min(interval, 60 * 60 * 1000)).unref?.();
}
