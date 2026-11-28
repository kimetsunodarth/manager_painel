# Snapshot Git sanitizado do SAP Compatibility

O branch `sap-compatibility-final` contém o código do Manager com a página SAP Compatibility e as melhorias da matriz PAM, recomendação de release e Crystal Reports.

Esse branch começa em um commit raiz independente para não carregar o histórico antigo que continha `backend/users.json`. Para obter essa versão:

```bash
git clone --single-branch --branch sap-compatibility-final https://github.com/kimetsunodarth/manager_painel.git
```

O guard de segurança sinalizou estes arquivos no snapshot original; por isso eles foram omitidos desta cópia Git:

- `backend/src/config/hana-clients/controlla-web.json` — configuração de cliente com credenciais; reprovisione os valores no ambiente de destino.
- `backend/scripts/test-control-center.js` — script de teste com senha literal.
- `backend/tests/agentEnrollment.test.js` — fixtures identificadas como chaves de API.
- `docs/MEMORIA_INTERNA.md` — documentação interna com senha literal.

O backup integral da VM está na pasta Google Drive `Projeto portais/vm-portais`. Ele preserva os dados operacionais e configurações da VM; mantenha o acesso à pasta restrito. Não copie credenciais do backup para o Git.

Como o branch tem um histórico independente, use-o para clonar a versão sanitizada. A integração deste snapshot ao histórico existente deve ser feita como uma migração revisada, não como merge automático.
