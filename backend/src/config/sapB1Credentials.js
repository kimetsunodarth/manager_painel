import fs from 'fs';
import path from 'path';
import { getConfigDir } from '../appRoot.js';
import { getLogCryptoKey } from '../utils/logCryptoKey.js';
import { decryptLine, encryptLine } from '../utils/encryptedLineLog.js';

const AUTH_STATE_FILE = path.join(getConfigDir(), 'sap-b1-auth.enc');

function readCredentials() {
  const key = getLogCryptoKey();
  if (!key) return { keyAvailable: false, credentials: null };
  if (!fs.existsSync(AUTH_STATE_FILE)) return { keyAvailable: true, credentials: null };
  try {
    const data = decryptLine(key, fs.readFileSync(AUTH_STATE_FILE, 'utf8'));
    return { keyAvailable: true, credentials: data };
  } catch (error) {
    console.warn('[SAP B1] Não foi possível ler as credenciais cifradas:', error.message);
    return { keyAvailable: true, credentials: null };
  }
}

export function getSapB1CredentialsSafe() {
  const { keyAvailable, credentials } = readCredentials();
  const suser = String(credentials?.suser || '').trim();
  return {
    configured: Boolean(suser && credentials?.password),
    suser: suser ? `${suser.slice(0, Math.min(4, suser.length))}***${suser.slice(-Math.min(2, suser.length))}` : '',
    passwordSet: Boolean(credentials?.password),
    keyAvailable,
  };
}

export function getSapB1Credentials() {
  const { credentials } = readCredentials();
  if (!credentials?.suser || !credentials?.password) return null;
  return { suser: credentials.suser, password: credentials.password };
}

export function saveSapB1Credentials({ suser, password }) {
  const key = getLogCryptoKey();
  if (!key) throw new Error('Chave de criptografia indisponível; as credenciais não foram salvas.');
  const existing = readCredentials().credentials || {};
  const nextSuser = typeof suser === 'string' && suser.trim() ? suser.trim() : String(existing.suser || '');
  const nextPassword = typeof password === 'string' && password ? password : String(existing.password || '');
  if (!nextSuser || !nextPassword) throw new Error('Informe o S-User e a senha SAP.');

  fs.mkdirSync(path.dirname(AUTH_STATE_FILE), { recursive: true, mode: 0o700 });
  const tempFile = `${AUTH_STATE_FILE}.tmp`;
  fs.writeFileSync(tempFile, encryptLine(key, { suser: nextSuser, password: nextPassword }), { mode: 0o600 });
  fs.renameSync(tempFile, AUTH_STATE_FILE);
  try { fs.chmodSync(AUTH_STATE_FILE, 0o600); } catch {}
  return getSapB1CredentialsSafe();
}
