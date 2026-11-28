import { useState, useEffect, useRef } from 'react';
import { api } from '../api/client';

// ─── Types ────────────────────────────────────────────────────────────────────

interface SqlVersion {
  fp: string; release: string; releaseType?: 'FP' | 'SP'; latest?: boolean; major?: string;
  windows?: string[]; sql?: string[]; clients?: string[];
  notes?: string; what_changed?: string[]; release_note_url?: string;
}

interface HanaVersion {
  fp: string; release: string; releaseType?: 'FP' | 'SP'; latest?: boolean;
  hana_db?: string[]; suse?: string[]; rhel?: string[]; windows?: string[];
  notes?: string; what_changed?: string[]; release_note_url?: string;
}

interface Hotfix {
  hf: string; released: string; desc: string; note?: string; note_url?: string; platforms?: string[];
}

interface CrystalCompat {
  sp: string; product?: string; runtime?: string; version?: string; note?: string; note_url?: string;
}

interface HanaRevision {
  status: 'current' | 'maintained' | 'eom'; eom_date?: string; note?: string; note_url?: string;
}

interface MatrixData {
  disclaimer?: string;
  sources?: { releaseNotes?: string; releaseHistory?: string; sqlPlatformMatrix?: string; hanaPlatformMatrix?: string; note?: string };
  sql_versions: SqlVersion[];
  hana_versions: HanaVersion[];
  crystal_compat?: Record<string, CrystalCompat>;
  crystal_compat_source?: { note?: string; version?: string; releasedAt?: string; checkedAt?: string; url?: string };
  release_forecast?: { fp: string; type: string; date: string; basedOn: { fp: string; type: string; date: string }[]; sourceUrl?: string; note?: string } | null;
  fp_hotfixes?: Record<string, Hotfix[]>;
  hana_revisions?: Record<string, HanaRevision>;
  downloads?: { label: string; note?: string; url?: string; search_term?: string; action_label?: string }[];
  links?: { icon?: string; title: string; desc?: string; url: string }[];
}

interface NewsItem {
  fp: string; releaseType?: 'FP' | 'SP'; platform: 'sql' | 'hana'; release: string;
  windows?: string[]; sql?: string[]; hana_db?: string[]; suse?: string[];
}

type Tab = 'lookup' | 'recommend' | 'sql' | 'hana' | 'matrix' | 'hana-rev' | 'crystal' | 'downloads' | 'links' | 'news';

interface SapCredsInfo {
  source?: string;
  suser?: string;
  configured?: boolean;
  hasSUser?: boolean;
  hasPassword?: boolean;
  maskedSUser?: string;
  canStoreInSettings?: boolean;
  keyAvailable?: boolean;
  passwordSet?: boolean;
}

interface SapStatusInfo {
  fetchedAt?: string;
  fetchedAtMs?: number;
  publicCheckedAt?: string;
  attemptedAt?: string;
  attemptedAtMs?: number;
  inProgress?: boolean;
  lastOk?: boolean;
  lastError?: string;
  pamCredentialsConfigured?: boolean;
  credentialKeyAvailable?: boolean;
  refreshMode?: string;
}

// ─── Chip helpers ─────────────────────────────────────────────────────────────

const ChipWin  = ({ v }: { v: string }) => <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-900/30 text-blue-300 border border-blue-700/40">{v}</span>;
const ChipSql  = ({ v }: { v: string }) => <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-900/30 text-sky-300 border border-sky-700/40">{v}</span>;
const ChipHana = ({ v }: { v: string }) => <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-orange-900/30 text-orange-300 border border-orange-700/40">{v}</span>;
const ChipSuse = ({ v }: { v: string }) => <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-green-900/30 text-green-300 border border-green-700/40">{v}</span>;
const ChipRhel = ({ v }: { v: string }) => <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-900/30 text-red-300 border border-red-700/40">{v}</span>;

const dedupeSentences = (value?: string) => {
  const text = String(value || '').trim();
  if (!text) return '';
  const parts = text
    .split(/(?<=[.!?])\s+/)
    .map(part => part.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const part of parts) {
    const norm = part.toLowerCase();
    if (kept.some(existing => existing.toLowerCase() === norm)) continue;
    kept.push(part);
  }
  return kept.join(' ');
};

const isSapOfficialUrl = (url?: string) => /(^https?:\/\/)([^/]+\.)?(sap\.com|support\.sap\.com)/i.test(String(url || ''));

interface SapB1PageProps {
  embedded?: boolean;
}

export function SapCompatibilityPage({ embedded = false }: SapB1PageProps) {
  const [tab, setTab] = useState<Tab>('lookup');
  const [matrix, setMatrix] = useState<MatrixData | null>(null);
  const [news, setNews] = useState<NewsItem[]>([]);
  const [loadingMatrix, setLoadingMatrix] = useState(false);
  const [loadingNews, setLoadingNews] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [platform, setPlatform] = useState<'sql' | 'hana'>('sql');
  const [lookupFp, setLookupFp] = useState('');
  const [lookupResult, setLookupResult] = useState<SqlVersion | HanaVersion | null>(null);
  const [lookupNotFound, setLookupNotFound] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [matrixView, setMatrixView] = useState<'sql' | 'hana'>('sql');
  const [recommendPlatform, setRecommendPlatform] = useState<'sql' | 'hana'>('sql');
  const [recommendInputs, setRecommendInputs] = useState({ sql: '', windows: '', client: '', hana: '', linuxType: 'suse', linux: '', hanaWindows: '' });
  const [recommendSubmitted, setRecommendSubmitted] = useState(false);
  const [recommendError, setRecommendError] = useState('');
  const [sapCredsInfo, setSapCredsInfo] = useState<SapCredsInfo | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [sapStatusInfo, setSapStatusInfo] = useState<SapStatusInfo | null>(null);
  const [sapSUser, setSapSUser] = useState('');
  const [sapPassword, setSapPassword] = useState('');
  // override removed (avoid inserting Fix Packs without real compatibility data)
  const [savingCreds, setSavingCreds] = useState(false);
  const [credsMsg, setCredsMsg] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const lastMatrixRefreshRef = useRef('');
  const formatRelease = (fp: string) => {
    const version = matrix?.sql_versions.find(v => v.fp === fp) || matrix?.hana_versions.find(v => v.fp === fp);
    return `${version?.releaseType || 'Release'} ${fp}`;
  };
  useEffect(() => {
    setLoadingMatrix(true);
    api<MatrixData>('/tools/sapb1/matrix')
      .then(d => setMatrix(d))
      .catch(() => {})
      .finally(() => setLoadingMatrix(false));
  }, []);

  const loadNews = () => {
    setLoadingNews(true);
    api<NewsItem[] | { news?: NewsItem[]; items?: NewsItem[] }>('/tools/sapb1/news')
      .then(d => setNews(Array.isArray(d) ? d : (d?.news ?? d?.items ?? [])))
      .catch(() => {})
      .finally(() => setLoadingNews(false));
  };

  useEffect(() => { loadNews(); }, []);

  useEffect(() => {
    api<SapStatusInfo>('/tools/sapb1/status').then(setSapStatusInfo).catch(() => setSapStatusInfo(null));
    api<SapCredsInfo>('/admin/sapb1/credentials')
      .then((data) => { setSapCredsInfo(data); setIsAdmin(true); })
      .catch(() => { setSapCredsInfo(null); setIsAdmin(false); });
  }, []);

  const loadSapStatus = () => {
    api<SapStatusInfo>('/tools/sapb1/status')
      .then(async (d) => {
        setSapStatusInfo(d);
        const refreshedAt = `${Number(d.fetchedAtMs || 0)}:${d.publicCheckedAt || ''}`;
        if (!d.inProgress && refreshedAt > lastMatrixRefreshRef.current) {
          lastMatrixRefreshRef.current = refreshedAt;
          const [nextMatrix, nextNews] = await Promise.all([
            api<MatrixData>('/tools/sapb1/matrix'),
            api<NewsItem[]>('/tools/sapb1/news'),
          ]);
          setMatrix(nextMatrix);
          setNews(Array.isArray(nextNews) ? nextNews : []);
        }
      })
      .catch(() => setSapStatusInfo(null));
  };

  useEffect(() => {
    lastMatrixRefreshRef.current = `${Number(sapStatusInfo?.fetchedAtMs || 0)}:${sapStatusInfo?.publicCheckedAt || ''}`;
  }, [sapStatusInfo?.fetchedAtMs, sapStatusInfo?.publicCheckedAt]);

  useEffect(() => {
    const timer = window.setInterval(loadSapStatus, 30000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshFromSap = async () => {
    setRefreshing(true);
    setCredsMsg(null);
    try {
      await api('/tools/sapb1/refresh', { method: 'POST', body: JSON.stringify({ force: true }) });
      setCredsMsg({ type: 'info', text: 'Consulta iniciada no backend. A matriz será atualizada assim que a SAP responder.' });
      for (let attempt = 0; attempt < 90; attempt++) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        const status = await api<SapStatusInfo>('/tools/sapb1/status');
        setSapStatusInfo(status);
        if (!status.inProgress) {
          const [m, n] = await Promise.all([
            api<MatrixData>('/tools/sapb1/matrix'),
            api<NewsItem[]>('/tools/sapb1/news'),
          ]);
          setMatrix(m);
          setNews(Array.isArray(n) ? n : []);
          if (!status.lastOk) {
            setCredsMsg({ type: 'err', text: status.lastError || 'A SAP não concluiu a atualização.' });
          } else if (!status.pamCredentialsConfigured) {
            setCredsMsg({ type: 'info', text: 'As fontes públicas foram verificadas, mas não atualizam a compatibilidade completa. Cadastre um S-User SAP no painel de credenciais abaixo para sincronizar o PAM.' });
          } else {
            setCredsMsg({ type: 'ok', text: 'Matriz sincronizada com o SAP PAM.' });
          }
          return;
        }
      }
      setCredsMsg({ type: 'info', text: 'A consulta continua no backend. O painel atualizará o status automaticamente.' });
    } catch (e: any) {
      loadSapStatus();
      setCredsMsg({ type: 'err', text: String(e?.message || 'Falha ao atualizar SAP.') });
    } finally {
      setRefreshing(false);
    }
  };

  const doLookup = () => {
    setLookupError('');
    if (!lookupFp.trim()) {
      setLookupError('Por favor, informe a versão a ser verificada.');
      setLookupResult(null);
      setLookupNotFound(false);
      return;
    }
    if (!matrix) return;
    const src = platform === 'sql' ? matrix.sql_versions : matrix.hana_versions;
    const norm = lookupFp.trim().replace(/\s+/g, '').toUpperCase().replace(/^FP/, '');
    const found = src.find(v => String(v.fp).replace(/\s+/g, '').toUpperCase() === norm)
                || src.find(v => String(v.fp).replace(/\s+/g, '').toUpperCase().includes(norm));
    setLookupResult(found ?? null);
    setLookupNotFound(!found);
  };

  const TABS: { id: Tab; label: string }[] = [
    { id: 'lookup',   label: '🔍 Verificar Versão' },
    { id: 'recommend',label: '🧭 Recomendar Instalação' },
    { id: 'sql',      label: '🗄️ SAP B1 SQL' },
    { id: 'hana',     label: '🔥 SAP B1 HANA' },
    { id: 'matrix',   label: '📊 Matriz Cruzada' },
    { id: 'hana-rev', label: '🔧 Revisões HANA DB' },
    { id: 'crystal',  label: '💎 Crystal Reports' },
    { id: 'downloads',label: '⬇️ Downloads' },
    { id: 'links',    label: '🔗 Links Oficiais' },
    { id: 'news',     label: '📰 Novidades' },
  ];

  if (loadingMatrix) {
    return (
      <div className="flex items-center justify-center py-24 text-gray-500">
        <span className="animate-spin text-2xl mr-3">⟳</span> Carregando dados SAP B1...
      </div>
    );
  }

  // ─── Tab renderers ───────────────────────────────────────────────────────────

  const renderRecommendation = () => {
    const sqlRows = matrix?.sql_versions ?? [];
    const hanaRows = matrix?.hana_versions ?? [];
    const versions: Array<SqlVersion | HanaVersion> = recommendPlatform === 'sql' ? sqlRows : hanaRows;
    const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const sqlOptions = unique(sqlRows.flatMap(v => v.sql ?? []));
    const windowsOptions = unique(versions.flatMap(v => v.windows ?? []));
    const clientOptions = unique(sqlRows.flatMap(v => v.clients ?? []));
    const hanaOptions = unique(hanaRows.flatMap(v => v.hana_db ?? []));
    const linuxOptions = unique(hanaRows.flatMap(v => recommendInputs.linuxType === 'suse' ? (v.suse ?? []) : (v.rhel ?? [])));
    const hasLineScopeOnly = (version: SqlVersion | HanaVersion) => String(version.notes || '').includes('PAM não segmentou este resumo por Fix Pack');
    const includes = (items: string[] | undefined, selected: string) => !selected || (items ?? []).some(item => item.toLowerCase() === selected.toLowerCase());
    const selectedCount = recommendPlatform === 'sql'
      ? [recommendInputs.sql, recommendInputs.windows, recommendInputs.client].filter(Boolean).length
      : [recommendInputs.hana, recommendInputs.linux].filter(Boolean).length + (recommendInputs.hanaWindows ? 1 : 0);
    const candidates = recommendSubmitted && !recommendError
      ? versions.filter(version => !hasLineScopeOnly(version) && (recommendPlatform === 'sql'
        ? includes((version as SqlVersion).sql, recommendInputs.sql)
          && includes(version.windows, recommendInputs.windows)
          && includes((version as SqlVersion).clients, recommendInputs.client)
        : includes((version as HanaVersion).hana_db, recommendInputs.hana)
          && includes(recommendInputs.linuxType === 'suse' ? (version as HanaVersion).suse : (version as HanaVersion).rhel, recommendInputs.linux)
          && includes(version.windows, recommendInputs.hanaWindows)))
      : [];
    const recommended = candidates[0];
    const newestDetected = versions.find(version => version.latest) ?? versions[0];
    const crystal = recommended ? matrix?.crystal_compat?.[recommended.fp] : null;
    const updateField = (field: keyof typeof recommendInputs, value: string) => setRecommendInputs(current => ({ ...current, [field]: value }));
    const selectField = (label: string, field: keyof typeof recommendInputs, options: string[], placeholder: string) => (
      <label className="flex flex-col gap-1 text-xs text-gray-400">
        <span>{label}</span>
        <select value={recommendInputs[field]} onChange={event => updateField(field, event.target.value)}
          className="h-10 rounded-lg border border-gray-700 bg-gray-800 px-3 text-sm text-gray-100 focus:border-cyan-500 focus:outline-none">
          <option value="">{placeholder}</option>
          {options.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      </label>
    );

    return (
      <div>
        <h2 className="text-sm font-bold text-gray-100 mb-1">Recomendar versão para esta instalação</h2>
        <p className="text-xs text-gray-400 mb-4">Informe os componentes já existentes. A recomendação usa o pacote SAP mais novo com matriz específica por Fix Pack que atende aos dados escolhidos.</p>
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
          <div className="mb-4 flex gap-2">
            {(['sql', 'hana'] as const).map(value => (
              <button key={value} onClick={() => { setRecommendPlatform(value); setRecommendSubmitted(false); setRecommendError(''); }}
                className={`rounded-lg border px-4 py-2 text-sm font-semibold ${recommendPlatform === value ? 'border-cyan-500 bg-cyan-900/30 text-cyan-200' : 'border-gray-700 bg-gray-800 text-gray-400'}`}>
                {value === 'sql' ? 'SQL Server' : 'SAP HANA'}
              </button>
            ))}
          </div>
          {recommendPlatform === 'sql' ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {selectField('SQL Server instalado', 'sql', sqlOptions, 'Selecione a versão')}
              {selectField('Windows Server do SAP B1', 'windows', windowsOptions, 'Selecione a versão')}
              {selectField('Windows Client (opcional)', 'client', clientOptions, 'Não filtrar cliente')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {selectField('SAP HANA DB instalado', 'hana', hanaOptions, 'Selecione a revisão')}
              <label className="flex flex-col gap-1 text-xs text-gray-400"><span>Distribuição Linux</span>
                <select value={recommendInputs.linuxType} onChange={event => { updateField('linuxType', event.target.value); updateField('linux', ''); }}
                  className="h-10 rounded-lg border border-gray-700 bg-gray-800 px-3 text-sm text-gray-100"><option value="suse">SUSE / SLES</option><option value="rhel">Red Hat Enterprise Linux</option></select>
              </label>
              {selectField('Versão Linux', 'linux', linuxOptions, 'Selecione a versão')}
              {selectField('Windows Server (opcional)', 'hanaWindows', windowsOptions, 'Não filtrar Windows Server')}
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button onClick={() => { setRecommendError(''); setRecommendSubmitted(true); if (selectedCount < 2) setRecommendError('Informe pelo menos dois componentes da instalação para cruzar a compatibilidade.'); }}
              className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-cyan-400">Encontrar versão compatível</button>
            <span className="text-xs text-gray-500">A combinação é baseada nos dados registrados no portal; confirme no PAM antes de produção.</span>
          </div>
          {recommendError && <div className="mt-4 rounded-lg border border-red-700/40 bg-red-950/20 p-3 text-sm text-red-300">{recommendError}</div>}
        </div>
        {recommendSubmitted && !recommendError && (
          <div className="mt-4 rounded-xl border border-gray-800 bg-gray-900 p-4">
            {recommended ? (
              <>
                <div className="text-xs font-semibold uppercase tracking-wide text-emerald-300">Versão mais nova que corresponde aos componentes informados</div>
                <div className="mt-1 text-2xl font-black text-gray-100">{formatRelease(recommended.fp)}</div>
                <div className="mt-2 text-sm text-gray-300">Crystal Reports: {crystal ? `${crystal.product || 'SAP Crystal Reports para SAP Business One'} ${crystal.sp}` : 'consulte a SAP Note 2329487 antes de atualizar o Crystal.'}</div>
                {crystal?.runtime && <div className="mt-1 text-xs text-gray-500">Runtime {crystal.runtime} · Designer {crystal.version}</div>}
                <div className="mt-3 text-xs text-gray-400">Esta é a versão mais recente registrada no portal que inclui a combinação selecionada. Confirme a versão atual no PAM e valide add-ons antes de atualizar.</div>
                {newestDetected && newestDetected.fp !== recommended.fp && hasLineScopeOnly(newestDetected) && (
                  <div className="mt-3 rounded-lg border border-amber-700/40 bg-amber-950/20 p-3 text-xs text-amber-200">
                    O release mais novo detectado é {formatRelease(newestDetected.fp)}, mas a SAP PAM retornou para ele um resumo da linha 10.0, sem separar a compatibilidade por Fix Pack. Por isso não usei esse resumo para aprovar a instalação.
                  </div>
                )}
              </>
            ) : <div className="text-sm text-amber-200">Não encontrei um Fix Pack com dados por versão que corresponda a todos os componentes escolhidos. Não vou sugerir uma versão sem essa comprovação; verifique a combinação no SAP PAM.</div>}
          </div>
        )}
      </div>
    );
  };

  const renderLookup = () => {
    const sqlLatest  = matrix?.sql_versions.find(v => v.latest) ?? matrix?.sql_versions[0];
    const hanaLatest = matrix?.hana_versions.find(v => v.latest) ?? matrix?.hana_versions[0];
    const forecastDate = matrix?.release_forecast?.date
      ? new Date(`${matrix.release_forecast.date}T12:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
      : '';
    return (
      <div>
        {matrix?.release_forecast && (
          <div className="mb-5 rounded-xl border border-cyan-800/40 bg-cyan-950/20 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold uppercase tracking-wide text-cyan-300">Próxima versão — estimativa</div>
                <div className="mt-1 text-lg font-bold text-gray-100">{matrix.release_forecast.type} {matrix.release_forecast.fp} · {forecastDate}</div>
                <div className="mt-1 text-xs text-gray-400">Projeção pela cadência das últimas quatro atualizações do What's New. A SAP ainda não anunciou uma data.</div>
              </div>
              {matrix.release_forecast.sourceUrl && <a className="text-xs text-cyan-300 hover:underline" href={matrix.release_forecast.sourceUrl} target="_blank" rel="noopener noreferrer">Histórico oficial SAP →</a>}
            </div>
          </div>
        )}
        {/* Lookup card */}
        <div className="rounded-xl p-5 mb-5 bg-gradient-to-br from-gray-900 to-blue-950/40 border border-blue-900/30">
          <h2 className="text-sm font-bold text-gray-100 mb-1">Verificar compatibilidade de uma versão</h2>
          <p className="text-xs text-gray-500 mb-4">Informe o Fix Pack e selecione a plataforma para ver os sistemas compatíveis.</p>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex border border-gray-700 rounded-lg overflow-hidden">
              <button onClick={() => { setPlatform('sql'); setLookupResult(null); setLookupNotFound(false); setLookupError(''); }}
                className={`px-4 h-9 text-sm font-semibold transition-colors ${platform === 'sql' ? 'bg-sky-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700'}`}>
                SQL
              </button>
              <button onClick={() => { setPlatform('hana'); setLookupResult(null); setLookupNotFound(false); setLookupError(''); }}
                className={`px-4 h-9 text-sm font-semibold transition-colors ${platform === 'hana' ? 'bg-orange-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700'}`}>
                HANA
              </button>
            </div>
            <input
              value={lookupFp} onChange={e => setLookupFp(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && doLookup()}
              placeholder="ex: 2602 ou 9.3 PL15"
              className="h-9 px-3 rounded-lg bg-gray-800 border border-gray-700 text-gray-100 text-sm w-48 focus:outline-none focus:border-[#00C8E0]/50"
            />
            <button onClick={doLookup}
              className="h-9 px-5 rounded-lg text-sm font-semibold bg-[#00C8E0] text-gray-900 hover:bg-[#00C8E0]/80 transition-colors">
              Verificar
            </button>
          </div>

          {lookupError && (
            <div className="mt-4 p-3 rounded-lg bg-red-900/20 border border-red-600/30 text-sm text-red-400">
              ⚠️ {lookupError}
            </div>
          )}

          {lookupNotFound && !lookupResult && !lookupError && (
            <div className="mt-4 p-3 rounded-lg bg-yellow-900/20 border border-yellow-600/30 text-sm text-yellow-400">
              ⚠️ Versão "{lookupFp}" não encontrada para {platform.toUpperCase()}. Verifique o número ou consulte o SAP PAM.
            </div>
          )}

          {lookupResult && (
            <div className="mt-4 p-4 rounded-lg bg-gray-800 border border-gray-700">
              <div className="text-sm font-bold text-gray-100 mb-3">
                SAP B1 {platform === 'hana' ? '(HANA)' : '10.0 (SQL)'} — {formatRelease(lookupResult.fp)}
                <span className="ml-2 text-xs text-gray-400">Release: {lookupResult.release}</span>
                {lookupResult.latest && <span className="ml-2 px-2 py-0.5 rounded text-[11px] font-bold bg-yellow-800/40 text-yellow-300">🆕 MAIS RECENTE</span>}
              </div>
              {(() => {
                const rows = platform === 'sql'
                  ? (() => {
                      const sv = lookupResult as SqlVersion;
                      return [
                        { label: 'Windows Server', chips: (sv.windows ?? []).map((w, i) => <ChipWin key={i} v={w} />) },
                        { label: 'SQL Server',     chips: (sv.sql ?? []).map((s, i) => <ChipSql key={i} v={s} />) },
                        { label: 'Win. Client',    chips: (sv.clients ?? []).map((c, i) => <ChipWin key={i} v={`Win ${c}`} />) },
                      ];
                    })()
                  : (() => {
                      const hv = lookupResult as HanaVersion;
                      return [
                        { label: 'SAP HANA DB', chips: (hv.hana_db ?? []).map((h, i) => <ChipHana key={i} v={h} />) },
                        { label: 'SUSE Linux',  chips: (hv.suse ?? []).map((s, i) => <ChipSuse key={i} v={s} />) },
                        { label: 'RHEL',        chips: (hv.rhel ?? []).map((r, i) => <ChipRhel key={i} v={r} />) },
                        { label: 'Windows Server', chips: (hv.windows ?? []).map((w, i) => <ChipWin key={i} v={w} />) },
                      ];
                    })();
                return (
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    {rows.map(row => (
                      <div key={row.label} className="bg-gray-900 rounded-lg p-3">
                        <div className="text-[10px] uppercase font-bold text-gray-500 tracking-wider mb-2">{row.label}</div>
                        <div className="flex flex-wrap gap-1">{row.chips.length ? row.chips : <span className="text-xs text-gray-600">—</span>}</div>
                      </div>
                    ))}
                  </div>
                );
              })()}
              {lookupResult.notes && (
                <div className="mt-3 text-xs text-gray-400 border-t border-gray-700 pt-3">📌 {lookupResult.notes}</div>
              )}
            </div>
          )}
        </div>

        {/* Disclaimer */}
        {matrix?.disclaimer && (
          <div className="mb-5 p-3 rounded-lg bg-yellow-900/15 border border-yellow-600/30 text-xs text-yellow-400">
            ⚠️ <strong>Aviso:</strong> {matrix.disclaimer}
          </div>
        )}

        {/* Latest cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[
            { v: sqlLatest, type: 'sql' as const, label: 'SAP B1 SQL — release mais recente', accent: 'border-sky-500' },
            { v: hanaLatest, type: 'hana' as const, label: 'SAP B1 HANA — release mais recente', accent: 'border-orange-500' },
          ].filter(x => x.v).map(({ v, type, label, accent }) => v && (
            <div key={type} className={`bg-gray-900 border-2 ${accent} rounded-xl p-5`}>
              <div className={`text-[11px] uppercase font-bold tracking-wider mb-1 ${type === 'sql' ? 'text-sky-400' : 'text-orange-400'}`}>{label}</div>
              <div className={`text-3xl font-black mb-1 ${type === 'sql' ? 'text-sky-400' : 'text-orange-400'}`}>{formatRelease(v.fp)}</div>
              <div className="text-xs text-gray-500 mb-3">Lançado: {v.release}</div>
              {type === 'sql' ? (
                <>
                  <div className="mb-2">
                    <div className="text-[10px] uppercase font-bold text-gray-500 mb-1">WINDOWS SERVER</div>
                    <div className="flex flex-wrap gap-1">{((v as SqlVersion).windows ?? []).map((w, i) => <ChipWin key={i} v={w} />)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase font-bold text-gray-500 mb-1">SQL SERVER</div>
                    <div className="flex flex-wrap gap-1">{((v as SqlVersion).sql ?? []).map((s, i) => <ChipSql key={i} v={s} />)}</div>
                  </div>
                  <div className="mt-2">
                    <div className="text-[10px] uppercase font-bold text-gray-500 mb-1">WINDOWS CLIENT</div>
                    <div className="flex flex-wrap gap-1">{((v as SqlVersion).clients ?? []).length
                      ? ((v as SqlVersion).clients ?? []).map((c, i) => <ChipWin key={i} v={`Win ${c}`} />)
                      : <span className="text-xs text-gray-600">Não informado</span>}</div>
                  </div>
                </>
              ) : (
                <>
                  <div className="mb-2">
                    <div className="text-[10px] uppercase font-bold text-gray-500 mb-1">SAP HANA DB</div>
                    <div className="flex flex-wrap gap-1">{((v as HanaVersion).hana_db ?? []).map((h, i) => <ChipHana key={i} v={h} />)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase font-bold text-gray-500 mb-1">SUSE LINUX</div>
                    <div className="flex flex-wrap gap-1">{((v as HanaVersion).suse ?? []).length
                      ? ((v as HanaVersion).suse ?? []).map((s, i) => <ChipSuse key={i} v={s} />)
                      : <span className="text-xs text-gray-600">Não informado</span>}</div>
                  </div>
                  <div className="mb-2">
                    <div className="text-[10px] uppercase font-bold text-gray-500 mb-1">RHEL</div>
                    <div className="flex flex-wrap gap-1">{((v as HanaVersion).rhel ?? []).length
                      ? ((v as HanaVersion).rhel ?? []).map((r, i) => <ChipRhel key={i} v={r} />)
                      : <span className="text-xs text-gray-600">Não informado</span>}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase font-bold text-gray-500 mb-1">WINDOWS SERVER</div>
                    <div className="flex flex-wrap gap-1">{((v as HanaVersion).windows ?? []).length
                      ? ((v as HanaVersion).windows ?? []).map((w, i) => <ChipWin key={i} v={w} />)
                      : <span className="text-xs text-gray-600">Não informado</span>}</div>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderVersionCard = (v: SqlVersion | HanaVersion, type: 'sql' | 'hana') => {
    const crystal = matrix?.crystal_compat?.[v.fp];
    const hasHotfixData = Object.prototype.hasOwnProperty.call(matrix?.fp_hotfixes ?? {}, v.fp);
    const hfs = (matrix?.fp_hotfixes?.[v.fp] ?? []).filter(h => type === 'hana' ? (h.platforms?.includes('hana') ?? true) : true);
    const wc = v.what_changed ?? [];
    const accentHdr = type === 'sql'
      ? (v.latest ? 'bg-yellow-900/30 border-yellow-600/30' : 'bg-sky-900/20 border-sky-800/30')
      : (v.latest ? 'bg-yellow-900/30 border-yellow-600/30' : 'bg-orange-900/20 border-orange-800/30');
    const fpColor = v.latest ? 'text-yellow-400' : type === 'sql' ? 'text-sky-400' : 'text-orange-400';

    return (
      <div key={v.fp} className={`bg-gray-900 border rounded-xl overflow-hidden ${v.latest ? 'border-yellow-600/50' : 'border-gray-800'}`}>
        <div className={`px-4 py-3 flex items-center justify-between border-b ${accentHdr}`}>
          <div className="flex items-center gap-2">
            <span className={`text-sm font-black ${fpColor}`}>{formatRelease(v.fp)}</span>
            {v.latest && <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-yellow-700 text-yellow-100">🆕 MAIS RECENTE</span>}
            {(v as SqlVersion).major === '9.3' && <span className="text-[10px] bg-red-900/40 text-red-400 px-1.5 py-0.5 rounded font-bold">v9.3</span>}
          </div>
          <div className="flex flex-col items-end gap-1">
            <span className="text-[11px] text-gray-500">📅 {v.release}</span>
            <div className="flex items-center gap-2">
              {hfs.length > 0 ? <span className="text-[10px] font-bold text-red-400 bg-red-900/30 px-2 py-0.5 rounded">🔧 {hfs.length} HF</span> : <span className="text-[10px] text-gray-600">{hasHotfixData ? 'Sem hotfixes' : 'Hotfixes não consultados'}</span>}
              {crystal && <span className="text-[10px] font-bold text-purple-400 bg-purple-900/30 px-2 py-0.5 rounded">💎 CR {crystal.sp}</span>}
            </div>
          </div>
        </div>
        <div className="px-4 py-3 space-y-2">
          {(() => {
            const rows = type === 'sql'
              ? (() => {
                  const s = v as SqlVersion;
                  return [
                    { label: 'Windows', chips: (s.windows ?? []).map((w, i) => <ChipWin key={i} v={w} />) },
                    { label: 'SQL Server', chips: (s.sql ?? []).map((q, i) => <ChipSql key={i} v={q} />) },
                    { label: 'Win. Client', chips: (s.clients ?? []).map((c, i) => <ChipWin key={i} v={`Win ${c}`} />) },
                  ];
                })()
              : (() => {
                  const h = v as HanaVersion;
                  return [
                    { label: 'HANA DB', chips: (h.hana_db ?? []).map((d, i) => <ChipHana key={i} v={d} />) },
                    { label: 'SUSE', chips: (h.suse ?? []).map((s, i) => <ChipSuse key={i} v={s} />) },
                    ...(h.rhel?.length ? [{ label: 'RHEL', chips: (h.rhel).map((r, i) => <ChipRhel key={i} v={r} />) }] : []),
                    { label: 'Windows Server', chips: (h.windows ?? []).map((w, i) => <ChipWin key={i} v={w} />) },
                  ];
                })();
            return rows.map(row => (
              <div key={row.label} className="flex items-start gap-2 text-xs">
                <span className="text-gray-500 w-20 flex-shrink-0 pt-0.5">{row.label}</span>
                <div className="flex flex-wrap gap-1">{row.chips.length ? row.chips : <span className="text-gray-600">Não informado</span>}</div>
              </div>
            ));
          })()}
          {dedupeSentences(v.notes) && <div className="text-xs text-gray-500 border-t border-gray-800 pt-2 mt-1">📌 {dedupeSentences(v.notes)}</div>}
          {wc.length > 0 && (
            <div className="border-t border-gray-800 pt-2 mt-1">
              <div className="text-[10px] uppercase font-bold text-gray-500 tracking-wider mb-1">O que mudou</div>
              <ul className="space-y-0.5">
                {wc.map((w, i) => <li key={i} className="text-xs text-gray-400 before:content-['▸'] before:text-[#00C8E0] before:mr-1">{w}</li>)}
              </ul>
              {v.release_note_url && (
                <a href={v.release_note_url} target="_blank" rel="noopener noreferrer"
                  className="text-xs text-[#00C8E0] hover:underline mt-1 inline-block">Ver release notes completas →</a>
              )}
            </div>
          )}
          {hfs.length > 0 && (
            <div className="border-t border-gray-800 pt-2 mt-1">
              <div className="text-[10px] uppercase font-bold text-gray-500 tracking-wider mb-2">Hotfixes disponíveis</div>
              {hfs.map((hf, i) => (
                <div key={i} className="bg-red-950/20 border border-red-900/30 rounded-lg p-2 mb-1.5">
                  <div className="flex items-center gap-2 mb-0.5">
                    <span className="text-[10px] font-bold bg-red-700 text-white px-1.5 py-0.5 rounded">{hf.hf}</span>
                    <span className="text-[10px] text-gray-500">{hf.released}</span>
                    {hf.note_url && <a href={hf.note_url} target="_blank" rel="noopener noreferrer" className="text-[10px] text-[#00C8E0] ml-auto">SAP Note {hf.note} →</a>}
                  </div>
                  <div className="text-xs text-gray-400">{hf.desc}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderMatrix = () => {
    if (!matrix) return null;
    const versions = matrixView === 'sql' ? matrix.sql_versions.slice(0, 14) : matrix.hana_versions.slice(0, 14);
    const headers = matrixView === 'sql'
      ? { win: [...new Set(versions.flatMap(v => (v as SqlVersion).windows ?? []))].sort((a, b) => b.localeCompare(a)),
          sql: [...new Set(versions.flatMap(v => (v as SqlVersion).sql ?? []))].sort((a, b) => b.localeCompare(a)) }
      : { hana: [...new Set(versions.flatMap(v => (v as HanaVersion).hana_db ?? []))].sort((a, b) => b.localeCompare(a)),
          suse: [...new Set(versions.flatMap(v => (v as HanaVersion).suse ?? []))].sort((a, b) => b.localeCompare(a)) };

    const Cell = ({ ok }: { ok: boolean }) => (
      <td className={`px-3 py-1.5 text-center text-xs font-bold ${ok ? 'bg-green-900/20 text-green-400' : 'text-gray-700'}`}>
        {ok ? '✅' : '—'}
      </td>
    );

    return (
      <div>
        <div className="flex items-center gap-3 mb-4">
          <button onClick={() => setMatrixView('sql')}
            className={`px-4 h-8 rounded-lg text-xs font-semibold transition-colors ${matrixView === 'sql' ? 'bg-sky-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700'}`}>
            Ver SQL
          </button>
          <button onClick={() => setMatrixView('hana')}
            className={`px-4 h-8 rounded-lg text-xs font-semibold transition-colors ${matrixView === 'hana' ? 'bg-orange-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700'}`}>
            Ver HANA
          </button>
        </div>
        <div className="text-xs text-gray-500 mb-3">✅ = Suportado &nbsp; — = Não suportado</div>

        {matrixView === 'sql' && 'win' in headers && (
          <>
            <div className="text-xs font-bold text-sky-400 mb-2">Windows Server</div>
            <div className="overflow-x-auto mb-6">
              <table className="border-collapse text-sm">
                <thead><tr className="bg-black/30">
                  <th className="text-left px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">Release</th>
                  <th className="text-left px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">Release</th>
                  {(headers.win ?? []).map(w => <th key={w} className="px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">WS {w}</th>)}
                </tr></thead>
                <tbody>
                  {versions.map(v => {
                    const sv = v as SqlVersion;
                    return (
                      <tr key={v.fp} className="border-t border-gray-800 hover:bg-white/[0.02]">
                        <td className={`px-3 py-1.5 text-xs font-bold whitespace-nowrap ${v.latest ? 'text-yellow-400' : 'text-sky-400'}`}>{formatRelease(v.fp)}{v.latest ? ' 🆕' : ''}</td>
                        <td className="px-3 py-1.5 text-xs text-gray-500 whitespace-nowrap">{v.release}</td>
                        {(headers.win ?? []).map(w => <Cell key={w} ok={(sv.windows ?? []).includes(w)} />)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="text-xs font-bold text-sky-400 mb-2">SQL Server</div>
            <div className="overflow-x-auto">
              <table className="border-collapse text-sm">
                <thead><tr className="bg-black/30">
                  <th className="text-left px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">Release</th>
                  <th className="text-left px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">Release</th>
                  {(headers.sql ?? []).map(s => <th key={s} className="px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">SQL {s}</th>)}
                </tr></thead>
                <tbody>
                  {versions.map(v => {
                    const sv = v as SqlVersion;
                    return (
                      <tr key={v.fp} className="border-t border-gray-800 hover:bg-white/[0.02]">
                        <td className={`px-3 py-1.5 text-xs font-bold whitespace-nowrap ${v.latest ? 'text-yellow-400' : 'text-sky-400'}`}>{formatRelease(v.fp)}{v.latest ? ' 🆕' : ''}</td>
                        <td className="px-3 py-1.5 text-xs text-gray-500 whitespace-nowrap">{v.release}</td>
                        {(headers.sql ?? []).map(s => <Cell key={s} ok={(sv.sql ?? []).includes(s)} />)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {matrixView === 'hana' && 'hana' in headers && (
          <>
            <div className="text-xs font-bold text-orange-400 mb-2">SAP HANA DB (SPS)</div>
            <div className="overflow-x-auto mb-6">
              <table className="border-collapse text-sm">
                <thead><tr className="bg-black/30">
                  <th className="text-left px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">Release</th>
                  <th className="text-left px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">Release</th>
                  {(headers.hana ?? []).map(h => <th key={h} className="px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">{h}</th>)}
                </tr></thead>
                <tbody>
                  {versions.map(v => {
                    const hv = v as HanaVersion;
                    return (
                      <tr key={v.fp} className="border-t border-gray-800 hover:bg-white/[0.02]">
                        <td className={`px-3 py-1.5 text-xs font-bold whitespace-nowrap ${v.latest ? 'text-yellow-400' : 'text-orange-400'}`}>{formatRelease(v.fp)}{v.latest ? ' 🆕' : ''}</td>
                        <td className="px-3 py-1.5 text-xs text-gray-500 whitespace-nowrap">{v.release}</td>
                        {(headers.hana ?? []).map(h => <Cell key={h} ok={(hv.hana_db ?? []).includes(h)} />)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="text-xs font-bold text-orange-400 mb-2">SUSE Linux Enterprise</div>
            <div className="overflow-x-auto">
              <table className="border-collapse text-sm">
                <thead><tr className="bg-black/30">
                  <th className="text-left px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">Release</th>
                  <th className="text-left px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">Release</th>
                  {(headers.suse ?? []).map(s => <th key={s} className="px-3 py-2 text-[10px] font-bold text-gray-500 uppercase whitespace-nowrap">SLES {s}</th>)}
                </tr></thead>
                <tbody>
                  {versions.map(v => {
                    const hv = v as HanaVersion;
                    return (
                      <tr key={v.fp} className="border-t border-gray-800 hover:bg-white/[0.02]">
                        <td className={`px-3 py-1.5 text-xs font-bold whitespace-nowrap ${v.latest ? 'text-yellow-400' : 'text-orange-400'}`}>{formatRelease(v.fp)}{v.latest ? ' 🆕' : ''}</td>
                        <td className="px-3 py-1.5 text-xs text-gray-500 whitespace-nowrap">{v.release}</td>
                        {(headers.suse ?? []).map(s => <Cell key={s} ok={(hv.suse ?? []).includes(s)} />)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    );
  };

  const renderHanaRevisions = () => {
    if (!matrix?.hana_revisions) return <div className="text-gray-500 text-sm py-8 text-center">Sem dados de revisões HANA.</div>;
    const statusCfg: Record<string, { label: string; cls: string }> = {
      current:    { label: 'Atual',        cls: 'bg-green-900/30 text-green-400 border-green-700/40' },
      maintained: { label: 'Suportado',    cls: 'bg-blue-900/30 text-blue-400 border-blue-700/40' },
      eom:        { label: 'Fim de Maint.',cls: 'bg-yellow-900/30 text-yellow-400 border-yellow-700/40' },
    };
    const spsUsage: Record<string, string[]> = {};
    matrix.hana_versions.forEach(v => {
      (v.hana_db ?? []).forEach(sps => {
        if (!spsUsage[sps]) spsUsage[sps] = [];
        spsUsage[sps].push(v.fp);
      });
    });

    return (
      <div>
        <h2 className="text-sm font-bold text-gray-100 mb-1">🔧 SAP HANA 2.0 — Revisões de Suporte (SPS)</h2>
        <p className="text-xs text-gray-500 mb-4">Cada SPS corresponde a um conjunto de revisões do SAP HANA 2.0. Consulte a SAP Note 2580954 para a lista completa.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead><tr className="bg-black/30">
              <th className="text-left px-4 py-2 text-[10px] font-bold text-gray-500 uppercase tracking-wider">SPS</th>
              <th className="px-4 py-2 text-[10px] font-bold text-gray-500 uppercase tracking-wider">Status</th>
              <th className="text-left px-4 py-2 text-[10px] font-bold text-gray-500 uppercase tracking-wider">Fim de Manutenção</th>
              <th className="text-left px-4 py-2 text-[10px] font-bold text-gray-500 uppercase tracking-wider">SAP B1 (FPs)</th>
              <th className="text-left px-4 py-2 text-[10px] font-bold text-gray-500 uppercase tracking-wider">SAP Note</th>
            </tr></thead>
            <tbody>
              {Object.entries(matrix.hana_revisions)
                .sort(([a], [b]) => b.localeCompare(a))
                .map(([sps, info]) => {
                  const st = statusCfg[info.status] ?? statusCfg.maintained;
                  const fps = spsUsage[sps] ?? [];
                  return (
                    <tr key={sps} className="border-t border-gray-800 hover:bg-white/[0.02]">
                      <td className="px-4 py-2 font-bold text-orange-400">{sps}</td>
                      <td className="px-4 py-2">
                        <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${st.cls}`}>{st.label}</span>
                      </td>
                      <td className="px-4 py-2 text-xs text-gray-400">{info.eom_date ?? '—'}</td>
                      <td className="px-4 py-2">
                        <div className="flex flex-wrap gap-1">
                          {fps.length ? fps.map(fp => (
                            <span key={fp} className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-orange-900/20 text-orange-400">FP {fp}</span>
                          )) : <span className="text-gray-600 text-xs">—</span>}
                        </div>
                      </td>
                      <td className="px-4 py-2">
                        {info.note && info.note_url
                          ? <a href={info.note_url} target="_blank" rel="noopener noreferrer" className="text-xs text-[#00C8E0] hover:underline">{info.note} →</a>
                          : <span className="text-gray-600 text-xs">—</span>}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  const renderCrystal = () => {
    const compat = matrix?.crystal_compat ?? {};
    const crystalSource = matrix?.crystal_compat_source;
    const crystalRows = Object.entries(compat).sort(([a], [b]) => {
      const rank = (value: string) => /^\d{4}$/.test(value) ? Number(value) : Number(value.match(/\d+/)?.[0] || 0);
      return rank(a) - rank(b);
    });
    const checkedAt = crystalSource?.checkedAt ? new Date(crystalSource.checkedAt).toLocaleString('pt-BR') : '';
    return (
      <div>
        <h2 className="text-sm font-bold text-gray-100 mb-1">💎 Crystal Reports — Compatibilidade por Fix Pack</h2>
        <p className="text-xs text-gray-500 mb-4">Use o pacote OEM “SAP Crystal Reports para SAP Business One”, não o Crystal Reports genérico para Visual Studio.</p>
        <div className="mb-4 rounded-xl border border-cyan-900/40 bg-cyan-950/20 px-4 py-3 text-xs text-cyan-100">
          {crystalSource ? (
            <span>Dados da SAP Note {crystalSource.note} versão {crystalSource.version}{crystalSource.releasedAt ? `, publicada em ${crystalSource.releasedAt}` : ''}{checkedAt ? `; consultada pelo portal em ${checkedAt}` : ''}.</span>
          ) : <span>A matriz de Crystal ainda não foi sincronizada com a SAP Note 2329487 nesta instalação do portal.</span>}
          <div className="mt-2 flex flex-wrap gap-4">
            <a href="https://me.sap.com/notes/2329487" target="_blank" rel="noopener noreferrer" className="font-semibold text-cyan-300 hover:underline">Abrir Nota SAP 2329487 →</a>
            <a href="https://me.sap.com/notes/3682323" target="_blank" rel="noopener noreferrer" className="font-semibold text-cyan-300 hover:underline">Crystal Reports 2025 para B1 →</a>
          </div>
        </div>
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-black/30">
              <th className="text-left px-4 py-2 text-[10px] font-bold text-gray-500 uppercase tracking-wider">Fix Pack</th>
              <th className="px-4 py-2 text-left text-[10px] font-bold text-gray-500 uppercase tracking-wider">Versão compatível do Crystal para B1</th>
            </tr></thead>
            <tbody>
              {Object.keys(compat).length === 0
                ? <tr><td colSpan={2} className="px-4 py-8 text-center text-gray-500 text-sm">Nenhum dado de Crystal Reports disponível.</td></tr>
                : crystalRows.map(([fp, info]) => (
                  <tr key={fp} className="border-t border-gray-800 hover:bg-white/[0.02]">
                    <td className="px-4 py-2 font-bold text-sky-400">{formatRelease(fp)}</td>
                    <td className="px-4 py-2">
                      <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-purple-900/30 text-purple-300 border border-purple-700/40">💎 {info.sp}</span>
                      {(info.runtime || info.version) && <div className="mt-1 text-[11px] text-gray-500">Runtime {info.runtime || '—'} · Designer {info.version || '—'}</div>}
                      {info.note_url && <a href={info.note_url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-[11px] text-cyan-300 hover:underline">Fonte SAP →</a>}
                    </td>
                  </tr>
                ))
              }
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  const renderDownloads = () => {
    const downloads = matrix?.downloads ?? [];
    if (!downloads.length) return <div className="text-gray-500 text-sm py-8 text-center">Nenhum link de download disponível.</div>;
    return (
      <div>
        <h2 className="text-sm font-bold text-gray-100 mb-1">⬇️ Links de Download Oficiais</h2>
        <p className="text-xs text-gray-500 mb-4">Todos os atalhos abaixo abrem direto no SAP for Me Software Center para você pesquisar a mídia oficial.</p>
        <div className="mb-4 rounded-xl border border-cyan-900/40 bg-cyan-950/20 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-cyan-100">
            <span className="rounded-full border border-cyan-700/40 bg-cyan-900/30 px-2 py-0.5 font-semibold">SAP oficial</span>
            <span>Portal validado:</span>
            <a href="https://me.sap.com/softwarecenter" target="_blank" rel="noopener noreferrer" className="font-semibold text-cyan-300 hover:underline">https://me.sap.com/softwarecenter</a>
          </div>
          <div className="mt-2 text-[11px] text-cyan-200/80">Dica: abra o portal e cole o termo de busca exibido em cada card.</div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {downloads.map((d, i) => (
            <div key={i} className="bg-gray-900 border border-gray-800 rounded-xl p-4 flex flex-col gap-3">
              <div className="flex items-start justify-between gap-3">
                <div className="text-sm font-bold text-gray-100">{d.label}</div>
                <span className="rounded-full border border-emerald-700/40 bg-emerald-900/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">SAP</span>
              </div>
              {d.note && <div className="text-xs text-gray-500">{d.note}</div>}
              {d.search_term && (
                <div className="rounded-lg border border-gray-800 bg-gray-950/70 px-3 py-2 text-[11px] text-gray-300">
                  <div className="mb-1 text-[10px] uppercase tracking-wide text-gray-500">Termo de busca</div>
                  <div className="font-semibold text-cyan-300 break-words">{d.search_term}</div>
                </div>
              )}
              {d.url && (
                <a href={d.url} target="_blank" rel="noopener noreferrer"
                  className="mt-auto inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#0070f2] text-white text-xs font-semibold hover:bg-[#003d8f] transition-colors">
                  ⬇️ {d.action_label || 'Abrir portal oficial'}
                </a>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderLinks = () => {
    const links = matrix?.links ?? [];
    if (!links.length) return <div className="text-gray-500 text-sm py-8 text-center">Nenhum link disponível.</div>;
    const sapLinks = links.filter((l) => isSapOfficialUrl(l.url));
    const externalLinks = links.filter((l) => !isSapOfficialUrl(l.url));
    const renderLinkGroup = (items: typeof links, title: string, hint: string) => (
      <div className="mb-4">
        <div className="flex items-center gap-2 mb-2">
          <div className="text-xs font-bold uppercase tracking-wide text-gray-400">{title}</div>
          <div className="text-[11px] text-gray-600">{hint}</div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {items.map((l, i) => (
            <a key={`${title}-${i}`} href={l.url} target="_blank" rel="noopener noreferrer"
              className="bg-gray-900 border border-gray-800 rounded-xl p-4 flex items-start gap-3 hover:border-[#00C8E0]/40 transition-colors no-underline">
              {l.icon && <span className="text-xl flex-shrink-0">{l.icon}</span>}
              <div>
                <div className="text-sm font-semibold text-[#00C8E0] mb-0.5">{l.title}</div>
                {l.desc && <div className="text-xs text-gray-500">{l.desc}</div>}
              </div>
            </a>
          ))}
        </div>
      </div>
    );
    return (
      <div>
        <h2 className="text-sm font-bold text-gray-100 mb-1">🔗 Fontes Oficiais SAP</h2>
        <p className="text-xs text-gray-500 mb-4">O PAM (Product Availability Matrix) é a referência definitiva e requer acesso S-User SAP.</p>
        {sapLinks.length > 0 && renderLinkGroup(sapLinks, 'SAP', 'Portais e documentação da SAP')}
        {externalLinks.length > 0 && renderLinkGroup(externalLinks, 'Dependências externas', 'Fabricantes de componentes suportados')}
      </div>
    );
  };

  const renderAdminCredsPanel = () => {
    if (!isAdmin) return null;
    return (
      <div className="mb-4 bg-gray-900 border border-gray-800 rounded-xl p-4">
        <div className="flex items-center justify-between gap-3 mb-2">
          <div>
            <div className="text-sm font-bold text-gray-100">🔐 Credenciais SAP (Admin)</div>
            <div className="text-xs text-gray-500">
              {sapCredsInfo
                ? (sapCredsInfo.configured ? `S-User: ${sapCredsInfo.suser || 'configurado'}` : 'Nenhuma credencial configurada.')
                : 'Sem acesso ao endpoint de credenciais (confirme se seu login está com role admin/super).'}
              {sapCredsInfo?.passwordSet ? ' · senha cifrada salva' : ''}
              {sapStatusInfo?.fetchedAt ? ` · PAM atualizado: ${new Date(sapStatusInfo.fetchedAt).toLocaleString('pt-BR')}` : ''}
            </div>
          </div>
          <button onClick={refreshFromSap} disabled={refreshing}
            className="h-8 px-4 rounded-lg text-xs font-semibold bg-gray-800 border border-gray-700 text-gray-300 hover:bg-gray-700 disabled:opacity-40 transition-colors">
            {refreshing ? '⟳ Consultando SAP...' : '🔄 Atualizar dados do SAP'}
          </button>
        </div>

        {credsMsg && (
          <div className={`mb-3 p-3 rounded-lg text-xs border ${
            credsMsg.type === 'ok'
              ? 'bg-green-900/15 border-green-600/30 text-green-300'
              : credsMsg.type === 'info'
                ? 'bg-yellow-900/15 border-yellow-600/30 text-yellow-300'
                : 'bg-red-900/15 border-red-600/30 text-red-300'
          }`}>
            {credsMsg.text}
          </div>
        )}

        {!!sapCredsInfo && !sapCredsInfo?.keyAvailable && (
          <div className="mb-3 p-3 rounded-lg bg-yellow-900/15 border border-yellow-600/30 text-xs text-yellow-400">
            A chave de criptografia do servidor não está disponível; as credenciais não podem ser armazenadas com segurança.
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <input value={sapSUser} onChange={e => setSapSUser(e.target.value)}
            placeholder="S-User (S-Number)"
            className="h-9 px-3 rounded-lg bg-gray-800 border border-gray-700 text-gray-100 text-sm focus:outline-none focus:border-[#00C8E0]/50"
          />
          <input value={sapPassword} onChange={e => setSapPassword(e.target.value)} type="password"
            placeholder="Senha SAP"
            className="h-9 px-3 rounded-lg bg-gray-800 border border-gray-700 text-gray-100 text-sm focus:outline-none focus:border-[#00C8E0]/50"
          />
        </div>
        <div className="mt-3 flex items-center gap-2">
          <button
            onClick={async () => {
              setSavingCreds(true);
              setCredsMsg(null);
              try {
                if (!sapSUser.trim() || !sapPassword.trim()) {
                  setCredsMsg({ type: 'err', text: 'Preencha S-User e senha.' });
                  return;
                }
                setCredsMsg({ type: 'info', text: 'Salvando credenciais...' });
                await api('/admin/sapb1/credentials', {
                  method: 'PATCH',
                  body: JSON.stringify({ suser: sapSUser.trim(), password: sapPassword }),
                });
                setSapPassword('');
                const d = await api<SapCredsInfo>('/admin/sapb1/credentials').catch(() => null);
                if (d) setSapCredsInfo(d);
                setCredsMsg({ type: 'ok', text: 'Credenciais salvas cifradas. A sincronização do PAM foi iniciada no backend.' });
                loadSapStatus();
              } catch (e: any) {
                const msg = String(e?.message || 'Falha ao salvar credenciais.');
                setCredsMsg({ type: 'err', text: msg });
              } finally {
                setSavingCreds(false);
              }
            }}
            disabled={savingCreds}
            className="h-9 px-5 rounded-lg text-sm font-semibold bg-[#00C8E0] text-gray-900 hover:bg-[#00C8E0]/80 disabled:opacity-40 transition-colors"
          >
            {savingCreds ? 'Salvando...' : 'Salvar'}
          </button>
          <div className="text-xs text-gray-500">A atualização automática roda a cada ~3h no backend.</div>
        </div>

        <div className="mt-4 pt-4 border-t border-gray-800">
          <div className="text-xs font-bold text-gray-400 mb-1">Override temporário</div>
          <div className="text-[11px] text-gray-500">
            Desativado: não inserimos Fix Packs sem dados reais de compatibilidade (evita versões “inventadas”).
          </div>
        </div>
      </div>
    );
  };

  const renderNews = () => (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <h2 className="text-sm font-bold text-gray-100">📰 Releases Recentes — SAP Business One</h2>
          <p className="text-xs text-gray-500 mt-0.5">Fix Packs mais recentes das linhas SQL e HANA.</p>
        </div>
      </div>
      {loadingNews ? (
        <div className="text-center py-8 text-gray-500 text-sm">⏳ Carregando...</div>
      ) : news.length === 0 ? (
        <div className="text-center py-8 text-gray-500 text-sm">Nenhuma novidade disponível.</div>
      ) : (
        <div className="space-y-3">
          {news.map((n, i) => (
            <div key={i} className="bg-gray-900 border border-gray-800 rounded-xl p-4">
              <div className="flex items-center gap-2 mb-2">
                <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${n.platform === 'sql' ? 'bg-sky-900/40 text-sky-400' : 'bg-orange-900/40 text-orange-400'}`}>
                  {n.platform.toUpperCase()}
                </span>
                <span className="text-sm font-bold text-gray-100">{formatRelease(n.fp)}</span>
                <span className="text-xs text-gray-500 ml-auto">📅 {n.release}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {n.platform === 'sql'
                  ? (n.windows ?? []).map((w, j) => <ChipWin key={j} v={w} />)
                  : (n.hana_db ?? []).map((h, j) => <ChipHana key={j} v={h} />)}
                {n.platform === 'sql'
                  ? (n.sql ?? []).map((s, j) => <ChipSql key={j} v={s} />)
                  : (n.suse ?? []).map((s, j) => <ChipSuse key={j} v={s} />)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderTab = () => {
    if (!matrix && tab !== 'news') return <div className="text-center py-12 text-gray-500 text-sm">Erro ao carregar dados SAP B1. Verifique o backend.</div>;
    switch (tab) {
      case 'lookup':   return renderLookup();
      case 'recommend':return renderRecommendation();
      case 'sql':      return <div className="grid grid-cols-1 md:grid-cols-2 gap-3">{matrix?.sql_versions.map(v => renderVersionCard(v, 'sql'))}</div>;
      case 'hana':     return <div className="grid grid-cols-1 md:grid-cols-2 gap-3">{matrix?.hana_versions.map(v => renderVersionCard(v, 'hana'))}</div>;
      case 'matrix':   return renderMatrix();
      case 'hana-rev': return renderHanaRevisions();
      case 'crystal':  return renderCrystal();
      case 'downloads':return renderDownloads();
      case 'links':    return renderLinks();
      case 'news':     return renderNews();
      default:         return null;
    }
  };

  return (
    <div className={`flex flex-col ${embedded ? 'h-full' : 'min-h-screen bg-[#080810]'}`}>
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-3 bg-gray-900/60 border-b border-gray-800">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-[#0070f2] flex items-center justify-center text-white font-bold text-xs">SAP</div>
          <div>
            <div className="text-sm font-bold text-gray-100">SAP Business One</div>
            <div className="text-[11px] text-gray-500">Compatibilidade & Releases</div>
          </div>
        </div>
        <div className="flex gap-2">
          <button onClick={refreshFromSap} disabled={refreshing || loadingNews}
            className="h-8 px-4 rounded-lg text-xs font-semibold bg-gray-800 border border-gray-700 text-gray-300 hover:bg-gray-700 disabled:opacity-40 transition-colors">
            {refreshing ? '⟳ Consultando SAP...' : '🔄 Atualizar SAP agora'}
          </button>
          <a href="https://apps.support.sap.com/sap/support/pam" target="_blank" rel="noopener noreferrer"
            className="h-8 px-4 rounded-lg text-xs font-semibold bg-[#0070f2] text-white hover:bg-[#003d8f] transition-colors inline-flex items-center">
            🔗 SAP PAM Oficial
          </a>
        </div>
      </div>

      {/* Tab bar */}
      <div className="flex gap-0.5 px-4 pt-3 pb-0 border-b border-gray-800 overflow-x-auto bg-gray-900/40">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-xs font-medium whitespace-nowrap border-b-2 transition-colors -mb-px ${
              tab === t.id
                ? 'text-[#00C8E0] border-[#00C8E0]'
                : 'text-gray-500 border-transparent hover:text-gray-300'
            }`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className={`flex-1 overflow-y-auto ${embedded ? 'p-5' : 'w-full max-w-7xl mx-auto px-5 py-6'}`}>
        {credsMsg && (
          <div className={`mb-4 p-3 rounded-lg text-xs border ${
            credsMsg.type === 'ok'
              ? 'bg-green-900/15 border-green-600/30 text-green-300'
              : credsMsg.type === 'info'
                ? 'bg-yellow-900/15 border-yellow-600/30 text-yellow-300'
                : 'bg-red-900/15 border-red-600/30 text-red-300'
          }`}>
            {credsMsg.text}
          </div>
        )}
        {isAdmin
          ? renderAdminCredsPanel()
          : !sapStatusInfo?.pamCredentialsConfigured && (
            <div className="mb-4 rounded-xl border border-yellow-700/40 bg-yellow-950/20 px-4 py-3 text-xs text-yellow-300">
              A sincronização completa do PAM precisa de um S-User SAP. O formulário de credenciais aparece aqui para usuários administradores; peça a um administrador para cadastrar o acesso se ele não estiver visível.
            </div>
          )}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-900 px-4 py-3">
          <div>
            <div className="text-sm font-semibold text-gray-100">SAP Compatibility integrado ao Manager</div>
            <div className="text-xs text-gray-500">
              PAM: {sapStatusInfo?.fetchedAt ? new Date(sapStatusInfo.fetchedAt).toLocaleString('pt-BR') : 'ainda sem sincronização completa'}
              {' · '}Fontes públicas SAP: {sapStatusInfo?.publicCheckedAt ? new Date(sapStatusInfo.publicCheckedAt).toLocaleString('pt-BR') : 'aguardando consulta'}
              {sapStatusInfo?.inProgress ? ' · sincronização em andamento' : ''}
              {!sapStatusInfo?.pamCredentialsConfigured ? ' · S-User necessário para atualizar a matriz PAM completa' : ''}
            </div>
          </div>
          <button onClick={refreshFromSap} disabled={refreshing}
            className="h-9 rounded-lg border border-gray-700 bg-gray-800 px-4 text-xs font-semibold text-gray-300 transition-colors hover:bg-gray-700 disabled:opacity-40">
            {refreshing ? '⟳ Consultando SAP...' : 'Atualizar dados do SAP'}
          </button>
        </div>
        {renderTab()}
      </div>
    </div>
  );
}

export default SapCompatibilityPage;
