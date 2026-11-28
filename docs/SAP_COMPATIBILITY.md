# SAP Compatibility no Ananim Manager

Atualizado em 28/11/2026 com base no código do Manager e no snapshot incluído no repositório. Os valores coletados no PAM e no SAP Support Portal são atualizados em execução e podem divergir do snapshot versionado.

## Recursos

- Verificação de compatibilidade por Fix Pack para SQL e HANA.
- Matrizes de plataformas, revisões de SAP HANA, revisões de suporte (SPS), hotfixes, downloads, links e novidades SAP.
- Coleta pública de releases e coleta autenticada do Product Availability Matrix (PAM), usando S-User salvo de forma cifrada no backend.
- Consulta autenticada da SAP Note 2329487 para a matriz do Crystal Reports para SAP Business One.
- Recomendação de release: compara a instalação informada (SQL ou HANA, banco, sistema operacional e cliente) com a compatibilidade disponível por Fix Pack. Uma compatibilidade resumida de linha não é tratada como confirmação de todos os Fix Packs.
- Previsão da próxima release baseada no histórico público de releases. É uma estimativa calculada, não uma data anunciada pela SAP.

## Crystal Reports

No snapshot versionado, FP 2511 e FP 2602 apontam para Crystal Reports 2025 SP0 P1 (runtime 13.0.38.5404; designer 14.4.0.5335). FP 2605, FP 2608 e SP 2611 apontam para Crystal Reports 2025 SP0 P7 (runtime 13.0.38.5404; designer 14.4.0.5542). A origem indicada é a SAP Note 2329487, revisão 37, publicada em 27/11/2026.

Use a combinação correspondente ao Fix Pack instalado e valide a SAP Note e o Software Center antes de baixar ou atualizar em produção. O download requer acesso SAP autorizado.

## Atualização e limites dos dados

- A coleta automática roda aproximadamente a cada três horas no backend; também pode ser iniciada manualmente pela tela.
- Releases públicas podem ser atualizadas sem S-User. A matriz PAM e a Nota Crystal exigem autenticação SAP válida.
- A exportação PAM de plataformas pode ser um resumo da linha 10.0 sem segmentação por Fix Pack. Nessa situação, o painel deve indicar a limitação e não replicar o resumo em cada release.
- A previsão depende do histórico público disponível. Se o backend não conseguir calcular a estimativa, a tela não deve apresentar uma data como se fosse confirmada.
- O snapshot `frontend/public/sap-compatibility.json` é fallback e não substitui a confirmação dos dados atuais no PAM e nas notas oficiais.

## Fontes oficiais

- [SAP Product Availability Matrix](https://support.sap.com/pam)
- [SAP Note 2329487 — Crystal Reports for SAP Business One Matrix](https://me.sap.com/notes/2329487)
- [SAP Software Center](https://me.sap.com/softwarecenter)
- Notas e documentação de release SAP Business One referenciadas na matriz do portal.

## Onde implementar

- Coleta e normalização: `backend/src/services/sapPamCollector.js`, `sapPamResults.js` e `sapCompatibilityService.js`.
- Rotas: `backend/src/routes/sapCompatibility.js`.
- Snapshot de fallback: `frontend/public/sap-compatibility.json`.
- Interface e recomendação: diretório `frontend/src`.

