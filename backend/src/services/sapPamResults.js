import { parsePamCsvCompatSummary, parsePamCsvMatrix } from './sapPamCsv.js';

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

function csvItems(files, prefix) {
  return files
    .filter((file) => String(file.tag || '').startsWith(prefix))
    .flatMap((file) => parsePamCsvMatrix(file.txt) || []);
}

function csvSummary(files, prefix, platform) {
  const summaries = files
    .filter((entry) => String(entry.tag || '').startsWith(prefix))
    .map((file) => parsePamCsvCompatSummary(file.txt, platform))
    .filter(Boolean);
  if (!summaries.length) return null;

  const merged = { ...summaries[0] };
  for (const summary of summaries.slice(1)) {
    for (const [key, value] of Object.entries(summary)) {
      if (!Array.isArray(value)) continue;
      merged[key] = [...new Set([...(merged[key] || []), ...value])];
    }
  }
  return merged;
}

function gridItems(grids) {
  const grid = Array.isArray(grids) ? grids[0] : null;
  if (!grid || !Array.isArray(grid.headerCells) || !Array.isArray(grid.rows)) return [];
  const headers = grid.headerCells;
  const fpIdx = headers.findIndex((value) => /fix\s*pack/i.test(value));
  if (fpIdx < 0) return [];
  const releaseIdx = headers.findIndex((value) => /release/i.test(value));
  const columns = (pattern) => headers.map((h, i) => ({ h, i })).filter(({ h }) => pattern.test(h));
  const win = columns(/windows\s*server/i);
  const sql = columns(/sql\s*server/i);
  const hana = columns(/hana/i);
  const suse = columns(/suse|sles/i);
  const rhel = columns(/rhel|red\s*hat/i);
  return grid.rows.map((row) => {
    const fp = String(row[fpIdx]?.text || '').replace(/[^0-9A-Za-z]/g, '').replace(/^FP/i, '');
    if (!/^\d{4}$/.test(fp)) return null;
    const pick = (cols) => cols.filter(({ i }) => row[i]?.ok).map(({ h }) => h.replace(/^ws\s*/i, '').replace(/^sql\s*/i, '').trim());
    return {
      fp,
      release: releaseIdx >= 0 ? String(row[releaseIdx]?.text || '') : '',
      win: pick(win).map((value) => /windows/i.test(value) ? value : `Windows ${value}`),
      sql: pick(sql).map((value) => /sql/i.test(value) ? value : `SQL ${value}`),
      hana: pick(hana),
      suse: pick(suse),
      rhel: pick(rhel),
    };
  }).filter(Boolean);
}

function upsertVersions(versions, items, platform) {
  for (const item of items) {
    const fp = String(item.fp || '').replace(/^FP/i, '').trim();
    if (!/^\d{4}$/.test(fp)) continue;
    let version = versions.find((entry) => String(entry.fp || '').replace(/^FP/i, '').trim() === fp);
    if (!version) {
      version = { fp, release: '', major: '10.0' };
      versions.push(version);
    }
    if (item.release) version.release = item.release;
    if (item.releaseType === 'FP' || item.releaseType === 'SP') version.releaseType = item.releaseType;
    if (platform === 'sql') {
      version.windows = item.win;
      version.sql = item.sql;
    } else {
      version.hana_db = item.hana;
      version.suse = item.suse;
      version.rhel = item.rhel;
      version.windows = item.win;
    }
    delete version.latest;
  }
  versions.sort((a, b) => releaseRank(b) - releaseRank(a));
  if (versions[0]) versions[0].latest = true;
}

function newsFromMatrix(matrix) {
  const sql = (matrix.sql_versions || []).slice(0, 6).map((version) => ({
    fp: String(version.fp), releaseType: version.releaseType, platform: 'sql', release: version.release || '',
    windows: version.windows || [], sql: version.sql || [],
  }));
  const hana = (matrix.hana_versions || []).slice(0, 6).map((version) => ({
    fp: String(version.fp), releaseType: version.releaseType, platform: 'hana', release: version.release || '',
    hana_db: version.hana_db || [], suse: version.suse || [],
  }));
  return sql.concat(hana).sort((a, b) => releaseRank(b) - releaseRank(a)).slice(0, 12);
}

export function parseSapPamResults({ collectedCsv, sqlCompat, hanaCompat, baseline }) {
  const sqlCsv = csvItems(collectedCsv, 'sql_');
  const hanaCsv = csvItems(collectedCsv, 'hana_');
  const sqlItems = sqlCsv.length ? sqlCsv : gridItems(sqlCompat);
  const hanaItems = hanaCsv.length ? hanaCsv : gridItems(hanaCompat);
  const sqlSummary = csvSummary(collectedCsv, 'sql_', 'sql');
  const hanaSummary = csvSummary(collectedCsv, 'hana_', 'hana');
  const hasDetails = [...sqlItems, ...hanaItems].some((item) =>
    [...(item.win || []), ...(item.sql || []), ...(item.hana || []), ...(item.suse || []), ...(item.rhel || [])].length > 0
  );
  if (!sqlItems.length && !hanaItems.length && !sqlSummary && !hanaSummary) {
    throw new Error('O SAP PAM não retornou matriz de Fix Packs nem resumo de plataformas; a matriz anterior foi mantida.');
  }
  if (!hasDetails && !sqlSummary && !hanaSummary) throw new Error('O SAP PAM não retornou combinações de plataforma; a matriz anterior foi mantida.');

  const matrix = structuredClone(baseline);
  matrix.sql_versions = Array.isArray(matrix.sql_versions) ? matrix.sql_versions : [];
  matrix.hana_versions = Array.isArray(matrix.hana_versions) ? matrix.hana_versions : [];
  upsertVersions(matrix.sql_versions, sqlItems, 'sql');
  upsertVersions(matrix.hana_versions, hanaItems, 'hana');
  const applySummary = (versions, summary, fields) => {
    if (!summary || !versions.length) return;
    const latest = versions.slice().sort((a, b) => releaseRank(b) - releaseRank(a))[0];
    for (const field of fields) {
      if (Array.isArray(summary[field]) && summary[field].length) latest[field] = summary[field];
    }
    const scopeNote = 'Compatibilidade de plataformas consultada no SAP PAM para a linha SAP Business One 10.0; o PAM não segmentou este resumo por Fix Pack.';
    const currentNotes = String(latest.notes || '');
    if (!currentNotes.includes(scopeNote)) latest.notes = [currentNotes, scopeNote].filter(Boolean).join(' ');
  };
  applySummary(matrix.sql_versions, sqlSummary, ['windows', 'sql', 'clients']);
  applySummary(matrix.hana_versions, hanaSummary, ['windows', 'hana_db', 'suse', 'rhel']);
  return { matrix, news: newsFromMatrix(matrix) };
}
