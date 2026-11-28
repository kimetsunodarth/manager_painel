export function parsePamCsvMatrix(csvText) {
  const text = String(csvText || '');
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 2) return null;

  const parseRow = (line) => {
    // very simple CSV parser for our expected data (no embedded newlines)
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; continue; }
        inQ = !inQ; continue;
      }
      if (!inQ && ch === ',') { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out.map(v => String(v || '').trim());
  };

  const header = parseRow(lines[0]).map(h => h.replace(/\s+/g, ' ').trim());
  const fixPackIdx = header.findIndex(h => /fix\s*pack/i.test(h) || /^fp$/i.test(h) || /fixpack/i.test(h));
  const releaseIdx = header.findIndex(h => /release/i.test(h) || /released/i.test(h));
  const colMap = header.map((h, idx) => ({ h, idx }));

  const windowsCols = colMap.filter(c => /windows\s*server/i.test(c.h)).map(c => ({ ...c, label: c.h.replace(/^ws\s*/i, '').replace(/^windows\s*/i, 'Windows ').trim() }));
  const sqlCols = colMap.filter(c => /sql\s*server/i.test(c.h)).map(c => ({ ...c, label: c.h.replace(/^sql\s*/i, 'SQL ').trim() }));
  const hanaCols = colMap.filter(c => /hana/i.test(c.h)).map(c => ({ ...c, label: c.h.trim() }));
  const suseCols = colMap.filter(c => /suse|sles/i.test(c.h)).map(c => ({ ...c, label: c.h.trim() }));
  const rhelCols = colMap.filter(c => /rhel|red\s*hat/i.test(c.h)).map(c => ({ ...c, label: c.h.trim() }));

  const items = [];
  for (const line of lines.slice(1)) {
    const row = parseRow(line);
    const fp = fixPackIdx >= 0 ? row[fixPackIdx] : '';
    const fpNorm = String(fp || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase().replace(/^FP/i, '');
    if (!fpNorm) continue;
    const release = releaseIdx >= 0 ? (row[releaseIdx] || '') : '';

    const isSupported = v => {
      const s = String(v || '').trim().toLowerCase();
      if (!s) return false;
      if (s === 'x' || s === 'y' || s === 'yes' || s === 'true' || s === 'supported') return true;
      if (s === '1' || s === 'ok' || s === '✓') return true;
      return false;
    };

    const win = windowsCols.filter(c => isSupported(row[c.idx])).map(c => c.label);
    const sql = sqlCols.filter(c => isSupported(row[c.idx])).map(c => c.label);
    const hana = hanaCols.filter(c => isSupported(row[c.idx])).map(c => c.label);
    const suse = suseCols.filter(c => isSupported(row[c.idx])).map(c => c.label);
    const rhel = rhelCols.filter(c => isSupported(row[c.idx])).map(c => c.label);

    const releaseType = /\bSP\b|support\s+package/i.test(release) ? 'SP' : /\bFP\b|feature\s+package/i.test(release) ? 'FP' : undefined;
    items.push({ fp: fpNorm, release, releaseType, win, sql, hana, suse, rhel });
  }

  return items.length ? items : null;
}

export function parsePamCsvCompatSummary(csvText, platform) {
  const text = String(csvText || '');
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 2) return null;

  const delimiter = ((lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length) ? ';' : ',';
  const parseRow = (line) => {
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; continue; }
        inQ = !inQ; continue;
      }
      if (!inQ && ch === delimiter) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out.map(v => String(v || '').trim());
  };

  const header = parseRow(lines[0]).map(h => h.replace(/\s+/g, ' ').trim().toLowerCase());
  const dbVersionIdx = header.findIndex(h => h.includes('database version'));
  const osIdx = header.findIndex((h, i) => i > dbVersionIdx && h === 'operating system');
  if (dbVersionIdx < 0 || osIdx < 0) return null;

  const summary = platform === 'hana'
    ? { release: '', hana_db: [], suse: [], rhel: [], windows: [], notes: ['Detalhes de compatibilidade extraídos automaticamente do SAP PAM.'] }
    : { release: '', windows: [], sql: [], clients: [], notes: ['Detalhes de compatibilidade extraídos automaticamente do SAP PAM.'] };

  for (const line of lines.slice(1)) {
    const row = parseRow(line);
    const dbVersion = String(row[dbVersionIdx] || '').toUpperCase();
    const osValue = String(row[osIdx] || '').toUpperCase();
    if (platform === 'sql') {
      const sqlMatch = dbVersion.match(/\b(20\d{2})\b/);
      if (sqlMatch) summary.sql.push(sqlMatch[1]);

      const winServerMatch = osValue.match(/WINDOWS SERVER\s+(20\d{2})/);
      if (winServerMatch) summary.windows.push(winServerMatch[1]);

      const clientMatch = osValue.match(/\bWINDOWS\s+(11|10|8\.1|8|7)\b/);
      if (clientMatch) summary.clients.push(clientMatch[1]);
    } else {
      const hanaSps = [...dbVersion.matchAll(/SPS?\s*0?(\d{1,2})/g)].map(m => `2.0 SPS${m[1].padStart(2, '0')}`);
      if (hanaSps.length) summary.hana_db.push(...hanaSps);
      else if (dbVersion.includes('SAP HANA DATABASE 2.0')) summary.hana_db.push('2.0');

      const suseMatch = osValue.match(/(?:SLES|SUSE SLES)\s*([0-9]{2})(?:\s*SP\s*0?([0-9]+))?/i);
      if (suseMatch) summary.suse.push(`${suseMatch[1]}${suseMatch[2] ? ` SP${Number(suseMatch[2])}` : ''}`);

      const rhelMatch = osValue.match(/RHEL\s*([0-9.]+)/i) || osValue.match(/RED HAT.*?([0-9.]+)/i);
      if (rhelMatch) summary.rhel.push(rhelMatch[1]);

      const winServerMatch = osValue.match(/WINDOWS SERVER\s+(20\d{2})/);
      if (winServerMatch) summary.windows.push(winServerMatch[1]);
    }
  }

  const uniq = (arr) => [...new Set((arr || []).map(v => String(v || '').trim()).filter(Boolean))];
  if (platform === 'sql') {
    summary.windows = uniq(summary.windows);
    summary.sql = uniq(summary.sql);
    summary.clients = uniq(summary.clients);
    return (summary.windows.length || summary.sql.length || summary.clients.length) ? summary : null;
  }
  summary.hana_db = uniq(summary.hana_db);
  summary.suse = uniq(summary.suse);
  summary.rhel = uniq(summary.rhel);
  summary.windows = uniq(summary.windows);
  return (summary.hana_db.length || summary.suse.length || summary.rhel.length || summary.windows.length) ? summary : null;
}

