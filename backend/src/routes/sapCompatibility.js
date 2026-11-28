import { Router } from 'express';
import { authMiddleware, requireAdmin } from '../middleware/auth.js';
import { logAction } from '../middleware/auditLog.js';
import { getSapB1CredentialsSafe, saveSapB1Credentials } from '../config/sapB1Credentials.js';
import {
  getSapCompatibilityMatrix,
  getSapCompatibilityNews,
  getSapCompatibilityStatus,
  startSapCompatibilityRefresh,
} from '../services/sapCompatibilityService.js';

const router = Router();
router.use('/tools/sapb1', authMiddleware);
router.use('/admin/sapb1', authMiddleware);

router.get('/tools/sapb1/matrix', (_req, res) => res.json(getSapCompatibilityMatrix()));
router.get('/tools/sapb1/news', (_req, res) => res.json(getSapCompatibilityNews()));
router.get('/tools/sapb1/status', (_req, res) => res.json(getSapCompatibilityStatus()));

router.post('/tools/sapb1/refresh', (req, res) => {
  const result = startSapCompatibilityRefresh('manual');
  if (!result.started && !result.inProgress) {
    res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
    return res.status(429).json({ error: 'Uma consulta SAP foi iniciada há pouco. Aguarde antes de tentar novamente.' });
  }
  logAction(req, 'sap-b1-refresh-start', { started: result.started });
  return res.status(result.started ? 202 : 200).json({ ok: true, inProgress: true, started: result.started });
});

router.get('/admin/sapb1/credentials', requireAdmin, (_req, res) => {
  res.json(getSapB1CredentialsSafe());
});

router.patch('/admin/sapb1/credentials', requireAdmin, (req, res) => {
  const { suser, password } = req.body || {};
  if (typeof suser !== 'string' || suser.trim().length === 0 || suser.trim().length > 255) {
    return res.status(400).json({ error: 'Informe um S-User válido (até 255 caracteres).' });
  }
  if (typeof password !== 'string' || password.length === 0 || password.length > 1024) {
    return res.status(400).json({ error: 'Informe a senha SAP (até 1024 caracteres).' });
  }
  try {
    const saved = saveSapB1Credentials({ suser, password });
    logAction(req, 'sap-b1-credentials-update', { configured: saved.configured });
    const refresh = startSapCompatibilityRefresh('credentials-updated');
    return res.json({ ok: true, credentials: saved, refreshStarted: refresh.started || refresh.inProgress });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Não foi possível salvar as credenciais SAP.' });
  }
});

export default router;
