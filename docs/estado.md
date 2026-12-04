# Estado do AlePDV — leia isto primeiro

Documento unico de situacao do projeto, para que qualquer pessoa ou agent que
abrir o repositorio saiba **o que ja foi feito, o que esta valendo e o que vem
agora** sem precisar de contexto de conversa.

Ultima atualizacao: **04/12/2026**, na `main` @ `e9d51ff`.

---

## 1. O que e este projeto, em tres linhas

- **ALESYS** (repo `davidvalter/Alesys_ERP`) e o ERP web em PHP e o **dono do
  banco `alesys`**. Nao altere o schema daqui.
- **AlePDV** (este repo) e o app Electron de PDV que **conecta direto no MySQL
  do ALESYS**. Nao tem banco proprio.
- **ALENFE** (repo `davidvalter/AleNFE`) e o gateway fiscal que conversa com a
  SEFAZ. O AlePDV o chama por HTTP.

Regra estrutural: **o schema nao e do AlePDV**. Toda coluna tocada tem de
existir em `Alesys_ERP/database/Alesys_Schema.sql`.

## 2. Onde esta a documentacao

| Documento | O que responde |
|---|---|
| `docs/integracao-nfce.md` | Como o AlePDV emite NFC-e: contrato do ALENFE, os 9 status, a maquina de estados do polling, idempotencia, criterios de aceite |
| `docs/plano-venda-nfce.md` | Contrato com o banco do ALESYS, as divergencias verificadas e o plano em 5 etapas |
| `docs/estado.md` (este) | O que ja foi entregue, o que esta pendente e as armadilhas de build |

Leia os dois primeiros antes de mexer em codigo fiscal. Eles citam arquivo e
linha do ALENFE e do ALESYS.

## 3. Decisao de arquitetura que esta valendo (02/12/2026)

O AlePDV e **independente do ALESYS para emitir nota** e **nao usa o webhook do
ALENFE**.

O webhook (`webhookConfig` e unico por `empresaId`) continua apontando para
`https://alesys.alecriminteligente.com.br/api/webhook_nfce.php`. O AlePDV
descobre o resultado assim:

```
POST /nfce/criar          -> devolve o id da nota no ALENFE
GET  /nfce/{id}/consulta  -> polling com intervalo crescente ate estado terminal
```

Sem servidor HTTP local. A porta 3010 **nao existe mais** no codigo; nao a
reintroduza.

Consequencia: o AlePDV **precisa gravar `DadosImpressao`** sozinho, porque e o
PDV web do ALESYS que le esse campo em `status_nfce.php`. Se nao gravar, o
cupom abre vazio na tela web.

## 4. O bug que motivou tudo (nao desfaca)

`nfce-worker.ts` do ALENFE grava `AUTORIZADA` e **em seguida sobrescreve com
`PROCESSADO`**. Portanto:

> **O status terminal de uma nota autorizada e `PROCESSADO`, nao `AUTORIZADA`.**

O codigo antigo so tratava `AUTORIZADA|REJEITADA|CONTINGENCIA|ERRO|CANCELADA`
como final. `PROCESSADO` caia em `continue`, consultava ate estourar 120 s, e o
caixa ficava em `fiscalStatus = 'sent'` **para sempre** — nota autorizada na
SEFAZ, pendente na tela, e o operador so saia reiniciando o app.

Estados locais hoje (`src/shared/types/api.ts`):

```
idle | processing | polling | authorized | contingency | rejected | indeterminate
```

`indeterminate` e o que impede a tela de travar quando a janela de consulta
esgota. Ele tem "Consultar situacao" e "Prosseguir sem o cupom".

## 5. O que ja esta entregue

### PR #2 — `33aa366` — Etapas 1 e 2 do plano

**Etapa 1 — falar a lingua do banco**

- `criarRegistro` usa `INSERT ... ON DUPLICATE KEY UPDATE` contra
  `UNIQUE KEY uq_pedido (PedidoId)`. O retry nao estoura mais `ER0900`.
- `NfceId` vai na coluna `NfceId`; `Protocolo` recebe so o protocolo da SEFAZ
  (antes era sobrescrito com `ALENFE:{id}`).
- `DadosImpressao` e `XmlContingencia` sao gravados; `Pedidos.StatusNFe` e
  propagado.
- 16 formas de pagamento com fallback `99` (`formaPagamento.ts`). Antes eram 4
  e `vale`/`outros` lancavam erro com o pagamento ja registrado.
- CFOP ausente **bloqueia**, igual ao `emitir_nfce.php`, em vez de assumir
  `5102`.
- `Pedidos.Cliente` persiste o CPF/CNPJ; a emissao rele do pedido.
- Fechamento do pedido e gravacao do pagamento na mesma transacao.

**Etapa 2 — consulta ativa**

- `fiscalPoller.ts`: backoff 1,5 s -> 15 s, janela de 5 min
  (`ALENFE_POLL_TIMEOUT_MS`), sem timer duplicado, cancelavel no shutdown.
- `alenfeStatus.ts` centraliza a classificacao de status. Nao espalhe `if
  status === ...` pelo codigo; use esse modulo.
- Conciliacao no boot via `fiscalRepo.getPendentes()`.
- `alenfeClient.cancelar` aponta para `POST /nfce/{id}/cancelar`
  (o `/api/documento/cancelar` nao existe no ALENFE).
- `webhookServer.ts` deletado.

### Como validar (roda sem SEFAZ, sem MySQL e sem display)

```bash
npm install
npm test        # 45/45 (maquina de estados) + 22/22 (poller com timers reais)
npm run typecheck
npm run build
```

Resultado na `main` em 04/12/2026: `tsc` main e renderer exit 0, as duas suites
verdes, `vite build` ok.

Os testes compilam o **codigo real** em `tmp/` e substituem apenas `electron`,
`axios` e os repositorios por stubs. Nao sao copias da logica.

## 6. O que falta — Etapas 3 a 5

Ordenado por valor. Detalhe em `docs/plano-venda-nfce.md` §6.

### Etapa 3 — a venda fica completa

1. Pedido so nasce com o primeiro item; "Limpar" **cancela** o pedido no banco
   (hoje so zera o carrinho local e deixa o pedido orfao).
2. Quantidade e observacao por item (hoje e 1 por clique).
3. Busca por codigo de barras (`Produtos.CodigoBarras` existe, com indice unico).
4. Desconto/acrescimo e taxa de servico no payload (`vDesc` real no cupom).

### Etapa 4 — caixa e acompanhamento

5. Vincular a venda ao `FechamentosCaixa` aberto. **Requer migration no
   ALESYS** (coluna nova ou tabela de vinculo) — nao e mudanca so deste repo.
6. Tela "Pedidos Abertos" (hoje e placeholder) e retomada de pedido.
7. Cancelamento de NFC-e pela tela, usando `POST /nfce/{id}/cancelar`.

### Etapa 5 — fiscal de verdade

8. `IBSCBS`/`IS` no payload e no ALENFE. **IBS/CBS e obrigatorio desde
   03/08/2026**; hoje o AleNFE nao emite esses grupos.
9. Motor tributario por item (CST/CSOSN, PIS/COFINS).

## 7. Pendencias fora deste repositorio (AleNFE)

Nao corrija aqui — o codigo e do AleNFE. Registrado para nao se perder:

- `GET /nfce/{id}/consulta` so preenche `xmlImpressao` quando
  `status === 'AUTORIZADA'`. Como o terminal e `PROCESSADO`, o XML volta
  `null` justamente no caso que funciona. Hoje o cupom sai pelos campos
  individuais e o **QR Code fica ausente**, com aviso na tela.
- `GET /nfce/{id}/consulta` esta **sem autenticacao**: qualquer um enumera
  notas pelo id.

## 8. Armadilhas de build e de teste

- **`package.json` truncado quebra tudo.** Um `package.json` comecando com
  `package {` em vez de `{` faz qualquer comando do Node falhar com
  `ERR_INVALID_PACKAGE_CONFIG`. Se `npm test` morrer assim, valide o JSON antes
  de culpar o codigo.
- **Nao reconstrua arquivo de memoria.** Ao editar via API do GitHub, copie o
  conteudo real (`git show origin/main:<arquivo>`) e confira com
  `git hash-object <arquivo>` contra o SHA do blob remoto. Ja se perdeu um
  rodape de tela assim.
- **O diff da API do GitHub vem truncado** em arquivos grandes. Confira
  `wc -l` antes de concluir.
- **Feche o PR e confira o que entrou na `main`.** Codigo mergeado nao leva
  documentacao junto automaticamente; ja aconteceu de a `main` ficar sem
  `docs/` porque o PR que a trazia estava aberto.
- **Nao ha MySQL nem display no ambiente de desenvolvimento remoto.** Tudo que
  envolve banco ou SEFAZ valida na maquina do David.
- **Tailwind**: `tailwind.config.ts` define so `emerald`, `charcoal` e `snow`.
  Classes `olive-*`, `rustic-*`, `cream-*` e `wood-*` usadas nos componentes
  **nao existem** e nao geram CSS. O `bg-rustic-900` do carrinho nao aplica.
  Isso continua pendente e nao foi tocado nas Etapas 1 e 2.
