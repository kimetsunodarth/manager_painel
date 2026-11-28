import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { getDataDir } from '../appRoot.js';
import { authenticateAndOpenSapPam } from './sapPamLogin.js';
import { parseSapPamResults } from './sapPamResults.js';

const DATA_DIR = getDataDir();

function parseCrystalCompatibilityNote(noteText) {
  const text = String(noteText || '').replace(/\s+/g, ' ').trim();
  const solution = text.split(/\bSolution\b/i).slice(1).join(' Solution ');
  if (!solution || !/2329487\s+-\s+Crystal Reports for SAP Business One Matrix/i.test(text)) return null;

  const sourceVersion = text.match(/Version:\s*(\d+)\s*,\s*Released On:\s*([0-9.]+)/i);
  const released = sourceVersion?.[2]?.split('.');
  const releasedAt = released?.length === 3 ? `${released[2]}-${released[1]}-${released[0]}` : '';
  const compat = {};
  const blocks = solution.split(/(?=Use SAP Business One 10\.0\s)/i);
  for (const block of blocks) {
    if (!/^Use SAP Business One 10\.0\s/i.test(block)) continue;
    const supported = block.match(/Only\s+(CR\s+[\w. ]+?)\s+for SAP Business One is supported/i);
    if (!supported) continue;
    const runtime = block.match(/SAP Crystal Reports runtime engine for \.NET Framework\s*\(version:\s*([^)]+)\)/i)?.[1]?.trim() || '';
    const designer = block.match(/SAP Crystal Reports for SAP Business One\s*\(version:\s*([^)]+)\)/i)?.[1]?.trim() || '';
    const product = supported[1].replace(/\s+/g, ' ').trim();
    const releases = [...block.slice(0, block.indexOf('SAP Crystal Reports runtime engine')).matchAll(/\b(?:SP|FP)\s*(2\d{2,3})\b/gi)];
    for (const [, fp] of releases) {
      compat[fp] = {
        product: 'SAP Crystal Reports for SAP Business One',
        sp: product.replace(/^CR\s*/i, ''),
        runtime,
        version: designer,
        note: 'Combinação obrigatória publicada pela SAP.',
        note_url: 'https://me.sap.com/notes/2329487',
      };
    }
  }
  if (!Object.keys(compat).length) return null;
  return {
    compat,
    source: {
      note: '2329487',
      version: sourceVersion?.[1] || '',
      releasedAt,
      checkedAt: new Date().toISOString(),
      url: 'https://me.sap.com/notes/2329487',
    },
  };
}

async function collectCrystalCompatibility(page) {
  try {
    await page.goto('https://me.sap.com/notes/2329487', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => {
      const text = document.body?.innerText || '';
      return text.includes('2329487 - Crystal Reports for SAP Business One Matrix') && text.includes('Solution');
    }, null, { timeout: 45000 });
    const text = await page.locator('body').innerText();
    return parseCrystalCompatibilityNote(text);
  } catch (error) {
    console.warn('[SAP B1] Não foi possível atualizar a Nota Crystal 2329487:', String(error?.message || error).slice(0, 180));
    return null;
  }
}

export async function fetchSapB1FromSapPortal(creds, baseline) {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  const collectedCsv = [];
  let page = null;
  const tsRun = new Date().toISOString().replace(/[:.]/g, '-');
  const downloadDir = path.join(DATA_DIR, `sap_b1_downloads_${tsRun}`);
  const isCompatibilityCsv = (csv) => {
    const lines = String(csv || '').split(/\r?\n/).filter(line => line.trim());
    const header = lines[0] || '';
    const delimited = header.includes(',') || header.includes(';');
    const hasFp = /fix\s*pack|fixpack|\bfp\b/i.test(header);
    const hasPamSummary = /database\s+version/i.test(header) && /operating\s+system/i.test(header);
    return delimited && lines.length >= 2 && (hasFp || hasPamSummary);
  };
  try {
    page = await browser.newPage();
    page.setDefaultTimeout(60000);
    try { fs.mkdirSync(downloadDir, { recursive: true }); } catch {}
    try {
      const client = await page.context().newCDPSession(page);
      await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
    } catch (e) {
    }

    await authenticateAndOpenSapPam(page, creds);

    // Try to open the SAP Business One matrix via the search input inside PAM.
    await page.waitForSelector('#pamSearchField', { state: 'visible', timeout: 60000 });
    await page.locator('#pamSearchField').fill('SAP Business One 10.0');
    // Select first suggestion (Dojo ComboBox) and navigate.
    await page.keyboard.press('ArrowDown').catch(() => {});
    await page.keyboard.press('Enter').catch(() => {});
    await page.keyboard.press('Enter').catch(() => {});
    // Give Dojo time to route to selected PV.
    await new Promise(r => setTimeout(r, 6000));



    // Click the main "SAP BUSINESS ONE 10.0" result (SQL) if present.
    const clickedPv = await page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll('a'));
      const pick = anchors.find(a => (a.textContent || '').trim().toUpperCase() === 'SAP BUSINESS ONE 10.0');
      if (pick) { pick.click(); return true; }
      return false;
    }).catch(() => false);
    if (clickedPv) await new Promise(r => setTimeout(r, 6000));

    const waitForNewCsvDownload = async (tag, timeoutMs = 30000) => {
      const startedAt = Date.now();
      const before = new Set();
      try {
        for (const f of fs.readdirSync(downloadDir)) before.add(f);
      } catch {}

      let lastPicked = '';
      while ((Date.now() - startedAt) < timeoutMs) {
        await new Promise(r => setTimeout(r, 350));
        let files = [];
        try { files = fs.readdirSync(downloadDir) || []; } catch {}
        const newFiles = files.filter(f => !before.has(f));
        const csvFiles = newFiles.filter(f => /\.csv$/i.test(f));
        const inProgress = newFiles.filter(f => /\.crdownload$/i.test(f));
        if (inProgress.length) continue;
        if (!csvFiles.length) continue;
        // pick newest by mtime
        let picked = csvFiles[0];
        let pickedMtime = 0;
        for (const f of csvFiles) {
          try {
            const st = fs.statSync(path.join(downloadDir, f));
            const mt = Number(st.mtimeMs || 0);
            if (mt >= pickedMtime) { pickedMtime = mt; picked = f; }
          } catch {}
        }
        if (picked && picked !== lastPicked) {
          lastPicked = picked;
          try {
            const full = path.join(downloadDir, picked);
            const txt = fs.readFileSync(full, 'utf8');
            if (isCompatibilityCsv(txt)) {
              collectedCsv.push({ tag, file: picked, txt });
              return true;
            }
          } catch {}
        }
      }
      return false;
    };

    // Try export CSVs for SQL and HANA matrices (best-effort; selectors may change).
    const tryExportCsv = async (tag) => {
      // Prefer fetching CSV directly (avoids browser download behavior differences).
      const fetched = await page.evaluate(async () => {
        const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const nodes = Array.from(document.querySelectorAll('a'));
        // Prefer technical release export endpoints (compat matrices), not the search result export.
        const a = nodes.find(n => /\/pamrest\/export\/relinfo/i.test(String(n.getAttribute('href') || ''))) ||
          nodes.find(n => /^techReleaseInfoCSVExportButton/i.test(String(n.getAttribute('id') || ''))) ||
          nodes.find(n => norm(n.textContent).includes('export as csv')) ||
          nodes.find(n => norm(n.textContent).includes('export') && norm(n.textContent).includes('csv')) ||
          nodes.find(n => /\/pamrest\/export\//i.test(String(n.getAttribute('href') || '')));
        if (!a) return { ok: false, reason: 'not_found', href: '' };
        let href = String(a.getAttribute('href') || '').trim();
        if (!href) return { ok: false, reason: 'no_href', href: '' };
        if (href.startsWith('/')) href = `${location.origin}${href}`;
        try {
          const resp = await fetch(href, { credentials: 'include' });
          const txt = await resp.text();
          return { ok: true, href, txt };
        } catch (e) {
          return { ok: false, reason: String(e?.message || e), href };
        }
      }).catch(() => ({ ok: false, reason: 'eval_failed', href: '' }));

      if (fetched?.ok && fetched?.txt) {
        const txt = String(fetched.txt || '');
        if (txt.length < 10_000_000 && isCompatibilityCsv(txt)) {
          collectedCsv.push({ tag, file: 'fetch', txt });
          await new Promise(r => setTimeout(r, 500));
          return true;
        }
      } else {
      }

      // Fallback: click and wait for a download file.
      await page.evaluate(() => {
        const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const nodes = Array.from(document.querySelectorAll('a,button,span'));
        const target = nodes.find(n => /techreleaseinfocsvexportbutton/i.test(String(n && (n.id || (n.getAttribute ? n.getAttribute('id') : '')) || ''))) ||
          nodes.find(n => norm(n.textContent).includes('export as csv')) ||
          nodes.find(n => norm(n.textContent).includes('export') && norm(n.textContent).includes('csv'));
        if (target) (target).click();
      }).catch(() => {});
      await waitForNewCsvDownload(tag).catch(() => false);
      await new Promise(r => setTimeout(r, 1200));
    };

    const clickTableView = async () => {
      const ok = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('a,button,span'));
        const btn = nodes.find(n => ((n.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()) === 'table');
        if (btn) { (btn).click(); return true; }
        return false;
      }).catch(() => false);
      if (ok) await new Promise(r => setTimeout(r, 5000));
      return ok;
    };

    const extractGridCompat = async () => {
      return await page.evaluate(() => {
        const isSupportedCell = (cell) => {
          if (!cell) return false;
          const txt = (cell.textContent || '').trim().toLowerCase();
          if (txt === 'x' || txt === '✓' || txt === 'y' || txt === 'yes' || txt === 'supported') return true;
          const img = cell.querySelector('img');
          if (img && /check|ok|yes|supported/i.test(img.getAttribute('src') || '')) return true;
          const cls = cell.getAttribute('class') || '';
          if (/supported|ok|yes/i.test(cls)) return true;
          // Some Dojo grids use background images for checkmarks.
          const style = window.getComputedStyle(cell);
          const bg = style.backgroundImage || '';
          if (/check|ok|yes|supported/i.test(bg)) return true;
          return false;
        };

        const grids = Array.from(document.querySelectorAll('.dojoxGrid, .dojoxGridMasterView'));
        const extracted = [];

        for (const g of grids) {
          const root = g.closest('.dojoxGrid') || g;
          const headerCells = Array.from(root.querySelectorAll('.dojoxGridHeader .dojoxGridCell')).map(c => (c.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
          if (!headerCells.length) continue;
          if (!headerCells.some(h => /fix\s*pack/i.test(h))) continue;

          const rows = Array.from(root.querySelectorAll('.dojoxGridRow')).slice(0, 200).map(r => {
            const cells = Array.from(r.querySelectorAll('.dojoxGridCell'));
            const vals = cells.map(c => ({ text: (c.textContent || '').replace(/\s+/g, ' ').trim(), ok: isSupportedCell(c) }));
            return vals;
          });
          if (!rows.length) continue;
          extracted.push({ headerCells, rows });
        }
        return extracted;
      }).catch(() => null);
    };

    const clickTechDetails = async (columnLabel) => {
      const ok = await page.evaluate((label) => {
        const wanted = String(label).replace(/\s+/g, ' ').trim().toLowerCase();
        const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();

        // Prefer Dojo grid (the overview is rendered as dojoxGrid).
        const grid = document.querySelector('.dojoxGrid') || null;
        if (grid) {
          const hdrCells = Array.from(grid.querySelectorAll('.dojoxGridHeader .dojoxGridCell'));
          const hdrTexts = hdrCells.map(c => norm(c.textContent));
          const colIdx = hdrTexts.findIndex(t => t === wanted);
          if (colIdx >= 0) {
            const firstRow = grid.querySelector('.dojoxGridRow') || null;
            if (!firstRow) return false;
            const cells = Array.from(firstRow.querySelectorAll('.dojoxGridCell'));
            const cell = cells[colIdx];
            if (!cell) return false;
            const a = cell.querySelector('a');
            if (a) { a.click(); return true; }
            const details = Array.from(cell.querySelectorAll('*')).find(el => /details/i.test(norm(el.textContent)));
            if (details) { details.click(); return true; }
          }
        }

        // Fallback: try plain HTML tables.
        const tables = Array.from(document.querySelectorAll('table'));
        const candidate = tables.find(tb => {
          const ths = Array.from(tb.querySelectorAll('th')).map(th => norm(th.textContent));
          return ths.includes('database platforms') && ths.includes('operating systems');
        }) || null;
        const table = candidate || document.querySelector('table') || document.body;

        const headers = Array.from(table.querySelectorAll('th'));
        const headerTexts = headers.map(h => norm(h.textContent));
        const idx = headerTexts.findIndex(h => h === wanted);
        if (idx < 0) return false;

        const row = table.querySelector('tbody tr') || table.querySelector('tr + tr') || null;
        if (!row) return false;
        const cells = Array.from(row.querySelectorAll('td'));
        const cell = cells[idx];
        if (!cell) return false;

        const a = cell.querySelector('a');
        if (a) { a.click(); return true; }
        const details = Array.from(cell.querySelectorAll('*')).find(el => /details/i.test(norm(el.textContent)));
        if (details) { details.click(); return true; }
        return false;
      }, columnLabel).catch(() => false);
      if (ok) await new Promise(r => setTimeout(r, 8000));
      return ok;
    };

    const clickBreadcrumbOverview = async () => {
      // Try to go back to overview within the dialog
      const ok = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('a,button,span'));
        const pick = nodes.find(n => ((n.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()) === 'overview');
        if (pick) { (pick).click(); return true; }
        return false;
      }).catch(() => false);
      if (ok) await new Promise(r => setTimeout(r, 6000));
      return ok;
    };

    const openPvTab = async (tabLabel) => {
      const ok = await page.evaluate((label) => {
        const wanted = String(label).replace(/\s+/g, ' ').trim().toLowerCase();
        const tabs = Array.from(document.querySelectorAll('a,button,span'));
        const norm = n => ((n.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase());
        const match = tabs.find(n => norm(n) === wanted) || tabs.find(n => norm(n).includes(wanted));
        if (match) { (match).click(); return true; }
        return false;
      }, tabLabel).catch(() => false);
      if (ok) await new Promise(r => setTimeout(r, 7000));
      return ok;
    };

    const extractSystemDataCompat = async () => {
      return await page.evaluate(() => {
        const isSupportedCell = (cell) => {
          if (!cell) return false;
          const txt = (cell.textContent || '').trim().toLowerCase();
          if (txt === 'x' || txt === '✓' || txt === 'y' || txt === 'yes' || txt === 'supported') return true;
          const img = cell.querySelector('img');
          if (img && /check|ok|yes|supported/i.test(img.getAttribute('src') || '')) return true;
          const cls = cell.getAttribute('class') || '';
          if (/supported|ok|yes/i.test(cls)) return true;
          const style = window.getComputedStyle(cell);
          const bg = style.backgroundImage || '';
          if (/check|ok|yes|supported/i.test(bg)) return true;
          return false;
        };

        const modal = document.querySelector('.dijitDialog, .dijitDialogPaneContent, .pamDialog, .pamPVDialog') || document.body;
        const tables = Array.from(modal.querySelectorAll('table'));
        const extracted = [];

        for (const table of tables) {
          const headers = Array.from(table.querySelectorAll('th')).map(th => (th.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
          if (!headers.length) continue;
          if (!headers.some(h => /fix\s*pack/i.test(h))) continue;

          const rows = Array.from(table.querySelectorAll('tr')).slice(1).map(tr => {
            const cells = Array.from(tr.querySelectorAll('td'));
            return cells.map(c => ({ text: (c.textContent || '').replace(/\s+/g, ' ').trim(), ok: isSupportedCell(c) }));
          }).filter(r => r.length);
          if (!rows.length) continue;
          extracted.push({ headerCells: headers, rows });
        }
        return extracted;
      }).catch(() => null);
    };

    const clickResultByText = async (text) => {
      const ok = await page.evaluate((t) => {
        const target = String(t).replace(/\s+/g, ' ').trim().toUpperCase();
        const candidates = Array.from(document.querySelectorAll('.pamPVLink, a, button'));
        const norm = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim().toUpperCase();
        const pick = candidates.find(el => norm(el) === target) || candidates.find(el => norm(el).includes(target));
        if (pick) { (pick).click(); return true; }
        return false;
      }, text).catch(() => false);
      if (ok) await new Promise(r => setTimeout(r, 7000));
      return ok;
    };

    // If we are still on search results, export SQL and HANA CSVs by clicking each PV.
    const sqlOk = await clickResultByText('SAP BUSINESS ONE 10.0');
    let sqlCompat = null;
    if (sqlOk) {
      const techOk = await openPvTab('Technical Release Information').catch(() => false);

      // Database Platforms (SQL Server)
      const dbOk = await clickTechDetails('Database Platforms').catch(() => false);
      
      if (dbOk) {
        await tryExportCsv('sql_db').catch(() => {});
      }
      const dbGrid = dbOk ? await extractGridCompat().catch(() => null) : null;
      if (dbOk) await clickBreadcrumbOverview().catch(() => {});

      // Operating Systems (Windows Server)
      const osOk = await clickTechDetails('Operating Systems').catch(() => false);
      
      if (osOk) {
        await tryExportCsv('sql_os').catch(() => {});
      }
      const osGrid = osOk ? await extractGridCompat().catch(() => null) : null;

      sqlCompat = [].concat(dbGrid || [], osGrid || []);
    }

    // Go back to results and export HANA.
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await new Promise(r => setTimeout(r, 2500));
    const hanaOk = await clickResultByText('SAP B1 10.0 FOR SAP HANA');
    let hanaCompat = null;
    if (hanaOk) {
      const techOk = await openPvTab('Technical Release Information').catch(() => false);

      const dbOk = await clickTechDetails('Database Platforms').catch(() => false);
      
      if (dbOk) {
        await tryExportCsv('hana_db').catch(() => {});
      }
      const dbGrid = dbOk ? await extractGridCompat().catch(() => null) : null;
      if (dbOk) await clickBreadcrumbOverview().catch(() => {});

      const osOk = await clickTechDetails('Operating Systems').catch(() => false);
      
      if (osOk) {
        await tryExportCsv('hana_os').catch(() => {});
      }
      const osGrid = osOk ? await extractGridCompat().catch(() => null) : null;

      hanaCompat = [].concat(dbGrid || [], osGrid || []);
    }

    const result = parseSapPamResults({ collectedCsv, sqlCompat, hanaCompat, baseline });
    const crystal = await collectCrystalCompatibility(page);
    if (crystal) {
      result.matrix.crystal_compat = { ...(result.matrix.crystal_compat || {}), ...crystal.compat };
      result.matrix.crystal_compat_source = crystal.source;
    }
    return result;
  } finally {
    await browser.close().catch(() => {});
    try { fs.rmSync(downloadDir, { recursive: true, force: true }); } catch {}
  }
}
