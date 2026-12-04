# AlePDV

PDV desktop (Electron + React + TypeScript) do Alecrim. Conecta direto no MySQL do
**ALESYS** (o ERP é o dono do banco — este repo não tem banco próprio) e emite NFC-e
pelo gateway **ALENFE**.

## Antes de mexer no código, leia

**`docs/estado.md`** — o retrato atual do projeto: arquitetura, a decisão de
consulta ativa, o que já foi entregue, o que falta e as armadilhas de build.
É o ponto de entrada e evita refazer trabalho já feito.

| Documento | O que responde |
|---|---|
| [`docs/estado.md`](docs/estado.md) | Situação atual, o que falta, armadilhas de build |
| [`docs/integracao-nfce.md`](docs/integracao-nfce.md) | Contrato do ALENFE, os 9 status, a máquina de estados do polling |
| [`docs/plano-venda-nfce.md`](docs/plano-venda-nfce.md) | Contrato com o banco do ALESYS, divergências verificadas, plano em 5 etapas |

## Rodando

```bash
npm install
npm run dev        # main + renderer + electron
npm test           # 45 + 22 testes, sem SEFAZ, sem MySQL e sem display
npm run typecheck
npm run build
```

O app completo precisa de display e do MySQL do ALESYS; os testes rodam sem nenhum
dos dois, compilando o código real e substituindo só `electron`, `axios` e os
repositórios por stubs.

## Fluxo de entrega

Branch por assunto e Pull Request para a `main` — nunca commit direto na `main`.
Commits em português com prefixo convencional (`feat(nfce):`, `fix(build):`,
`docs(pdv):`).

## Estado resumido (04/12/2026)

- **Etapas 1 e 2 entregues** (PR #2, `33aa366`): emissão por consulta ativa, sem
  webhook e sem dependência do ALESYS para emitir; o status terminal `PROCESSADO`
  passou a ser reconhecido como autorizada, o que destrava o caixa.
- **Pendente:** Etapas 3 a 5 — venda completa (quantidade, código de barras,
  desconto), caixa e cancelamento de NFC-e, e o grupo `IBSCBS`/`IS`.
