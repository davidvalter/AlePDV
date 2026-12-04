# AlePDV × Alesys_ERP — contrato do PDV e plano de venda/emissão

Levantamento de 02/12/2026. Fontes lidas: `davidvalter/AlePDV` (HEAD `704f4b1`) e `davidvalter/Alesys_ERP` (147 commits, 328 arquivos).

> Escopo: **venda e emissão de NFC-e**. A especificação da integração fiscal está em `docs/integracao-nfce.md`.

> **Situação em 04/12/2026:** as Etapas 1 e 2 foram implementadas e mergeadas na `main`
> (PR #2, `33aa366`). O retrato atual do projeto, o que fazer em seguida e as
> armadilhas de build estão em `docs/estado.md`. As divergências descritas nas
> seções 3.x são o **diagnóstico original**, feito antes da correção — servem
> como justificativa, não como descrição do código de hoje.

---

## 1. Quem é quem

| Camada | O que é | Dono dos dados |
|---|---|---|
| **ALESYS** (`Alesys_ERP`) | ERP web em PHP. É o **dono do banco** `alesys` e do módulo Vendas/PDV web | Sim — cria todas as tabelas |
| **AlePDV** | App Electron que **conecta direto no MySQL do ALESYS**. Não tem banco próprio | Não — usa as tabelas do ALESYS |
| **ALENFE** | Gateway fiscal. Recebe o payload e conversa com a SEFAZ | Não — só guarda XML/status na `VendasNFCE` do ALESYS |

Consequência de projeto: **o schema não é do AlePDV**. Toda coluna que ele toca tem que existir no `database/Alesys_Schema.sql`, e qualquer alteração precisa de migration em `database/migrations/` (é o processo que o README do ALESYS define).

### Existem DOIS PDVs escrevendo nas mesmas tabelas

O ALESYS tem um PDV web próprio, completo:

```
public/vendas/pdv.php      → tela
public/js/pdv.js           → carrinho, pagamento, clienteDocumento
public/api/save_venda.php  → INSERT Pedidos/ItensPedido/Pagamentos (transação, 1 chamada)
public/js/pdv_nfce.js      → emissão + polling + modal de cupom
public/api/emitir_nfce.php → monta payload e chama ALENFE
public/api/status_nfce.php → polling leve (só lê o banco)
public/api/consultar_nfce.php → reconsulta manual
public/api/webhook_nfce.php   → recebe o callback do ALENFE
```

O AlePDV reimplementa o mesmo fluxo em Electron, em cima das mesmas tabelas. **Os dois podem rodar ao mesmo tempo em máquinas diferentes.** Isso define uma regra: o AlePDV não pode divergir do que o PHP grava, senão a `VendasNFCE` fica com formato misto.

---

## 2. Como o webhook fecha o ciclo no ALESYS (e por que o AlePDV não o usa)

O ALENFE entrega o resultado em **um único endereço** por empresa (`webhookConfig`, unique por `empresaId`). No ALESYS esse endereço é `public/api/webhook_nfce.php`, que:

1. valida `x-webhook-token` e, se vier, a assinatura HMAC-SHA256 do body cru (`hash_equals`);
2. mapeia evento → status (`NFC_E_AUTORIZADA` → `AUTORIZADA`, etc.);
3. extrai os dados do XML (`extrairDadosXmlNfce`) — chave, protocolo, número, série, emitente, itens, totais, QR Code;
4. localiza a venda por `NfceId` ou `ChaveAcesso`;
5. grava na `VendasNFCE` **incluindo `DadosImpressao`** (o cupom pronto em JSON);
6. propaga para `Pedidos.StatusNFe`.

O caminho oficial do PDV web é: **grava → ALENFE → webhook do PHP grava `DadosImpressao` → o PDV só faz polling em `status_nfce.php`, que é um `SELECT`**.

**Decisão (02/12/2026):** esse webhook continua apontando para o ALESYS e o AlePDV **não** vai usá-lo. O AlePDV é independente do ALESYS para emitir: fala direto com o ALENFE e descobre o resultado por consulta ativa. Especificação completa em `docs/integracao-nfce.md`.

Consequência: o AlePDV **precisa gravar `DadosImpressao`** ele mesmo, senão uma nota emitida por ele abre o cupom vazio na tela web do ALESYS.

---

## 3. Divergências confirmadas contra o schema real

Todas verificadas no `database/Alesys_Schema.sql`, não por dedução.

### 3.1 `VendasNFCE` tem `UNIQUE KEY uq_pedido (PedidoId)`

```sql
PRIMARY KEY (`Id`),
UNIQUE KEY `uq_pedido` (`PedidoId`),
```

O ALESYS trata isso explicitamente:

```sql
INSERT INTO VendasNFCE (...) VALUES (?, ?, 'ENVIADA', ?, ?, 1)
ON DUPLICATE KEY UPDATE
    NfceId = VALUES(NfceId), Status = 'ENVIADA',
    PayloadEnvio = VALUES(PayloadEnvio),
    DadosImpressao = VALUES(DadosImpressao),
    Tentativas = Tentativas + 1
```

O AlePDV faz `INSERT` puro (`fiscalRepo.criarRegistro`) e `UPDATE ... WHERE Id = ?`.

**Consequência:** a segunda emissão do mesmo pedido — exatamente o que o botão "TENTAR NOVAMENTE" faz — estoura **`ER0900 Duplicate entry for key 'uq_pedido'`**. O retry está quebrado por construção.

### 3.2 O documento do cliente não é persistido

O PDV web guarda em `Pedidos.Cliente` (`pdv.js`: `cliente: document.getElementById('clienteDocumento').value`).

O AlePDV manda o documento só em memória (`fiscalService.emitir(pedidoId, documentoCliente)`), e `pedidoRepo.create` grava `Cliente: null` fixo.

**Consequência:** se a emissão falhar e o operador tentar de novo depois, o CPF digitado **se perdeu** e a nota sai sem o documento do consumidor — ou com o `ALENFE_CPF_PADRAO`, que é um CPF qualquer. Em produção isso é emissão com destinatário errado.

### 3.3 CFOP: o ALESYS bloqueia, o AlePDV inventa

| | ALESYS | AlePDV |
|---|---|---|
| NCM vazio | bloqueia: "O item 'X' está sem NCM cadastrado" | bloqueia (ok) |
| CFOP vazio | bloqueia: "está sem CFOP cadastrado" | **assume `5102`** e emite |
| Unidade | `UN` | `UN` (ok) |

`fiscalService.ts`: `const cfop = String(item.CFOP ?? '5102')`. Uma venda de bebida com ST, ou entrega fora do estabelecimento, sai com CFOP genérico e pode ser autorizada pelo fisco e estar errada contabilmente.

### 3.4 Mapa de forma de pagamento incompleto

O schema aceita `enum('dinheiro','cartao_credito','cartao_debito','pix','vale','outros')`.
O ALESYS mapeia 16 formas para o `tPag` da NFC-e.
O AlePDV mapeia **4** e **lança erro** para qualquer outra.

**Consequência:** venda paga com vale (comum em restaurante) ou "outros" **não emite nota nenhuma** — o erro sobe como "Forma de pagamento não mapeada". O pagamento já foi registrado, então o pedido ficou fechado e sem nota.

### 3.5 `Pedidos.FormaPagamentoId` fica nulo

O campo tem FK para `FinanceiroFormasPagamento` e é preenchido pelo `save_lancamento_manual_vendas.php`. O AlePDV chama `pedidoRepo.fechar(pedidoId, null)` — sempre. O `save_fechamento_caixa.php` também grava `NULL`, então há precedente; mas o dado fica inconsistente entre os caminhos de venda.

### 3.6 Ninguém baixa estoque numa venda de PDV

`save_venda.php` (PDV web) **não** chama `processarBaixaEstoque`; só o `save_lancamento_manual_vendas.php` chama. O AlePDV também não chama. É decisão de negócio pendente, não bug.

---

## 4. O que trava a VENDA (não a nota)

| # | Problema | Efeito no balcão |
|---|---|---|
| V1 | Pedido de `balcao` é aberto **no boot** e nunca é reutilizado se o app reiniciar com ele aberto. Não há tela de "Pedidos Abertos" | reiniciar o app deixa pedidos órfãos com `Status = 'aberto'`, poluindo o `dashboard_resumo.php` do ALESYS |
| V2 | `fechar` + `registrar pagamento` em duas chamadas sem transação | pedido fechado sem pagamento se o insert falhar |
| V3 | `clear()` do botão "Limpar" zera o carrinho **local** e **não cancela o pedido no banco** | pedido órfão a cada limpeza |
| V4 | Um item por clique, sem quantidade, sem observação | não atende "2 cervejas"; `ItensPedido.Observacoes` existe e não é usado |
| V5 | Desconto, acréscimo, taxa de serviço e sangria não existem | `totais.vDesc` fixo em 0 |
| V6 | Venda não pertence a nenhum caixa: `FechamentosCaixa` não tem `PedidoId`, e o fechamento é digitado à mão | não dá para conferir caixa a partir das vendas — nem no AlePDV nem no web |
| V7 | Não há como consultar/cancelar um pedido já fechado | erro de operador fica no banco |
| V8 | Sem leitor de código de barras (busca por nome só) | `Produtos.CodigoBarras` existe, índice único, e não é usado |

---

## 5. O que trava a EMISSÃO

| # | Problema | Efeito fiscal |
|---|---|---|
| E1 | `INSERT` puro em `VendasNFCE` contra `uq_pedido` | retry quebra com ER0900 (ver 3.1) |
| E2 | Não grava `DadosImpressao` | cupom vazio no PDV web |
| E3 | `PROCESSADO` não é reconhecido como autorizada | nota autorizada trava o caixa — ver `docs/integracao-nfce.md` §2.3 |
| E4 | Ignora o webhook oficial (porta 3010 própria, sem token nem HMAC) | status depende de polling que nunca conclui; porta aberta sem auth |
| E5 | `Protocolo` (`varchar(20)`) é sobrescrito com `ALENFE:{id}` | perde o significado da coluna; colide com o protocolo real da SEFAZ |
| E6 | Documento do cliente não persistido | ver 3.2 |
| E7 | CFOP `5102` silencioso | ver 3.3 |
| E8 | 4 formas de pagamento | ver 3.4 |
| E9 | Sem `XmlContingencia` (coluna existe, o ALESYS usa) | contingência perde o XML |
| E10 | Sem reconsulta manual e sem conciliação no boot (`getPendentes` existe e não é chamado) | nota autorizada depois do timeout fica invisível |
| E11 | Sem grupo `IBSCBS`/`IS` no payload (igual ALESYS e ALENFE) | risco na volta da exigência, em agosto |

---

## 6. Plano proposto — ordem por valor para venda e emissão

### Etapa 1 — o PDV passa a falar a língua do banco (1 PR, sem UI) — ✅ ENTREGUE (PR #2, `33aa366`)

1. `criarRegistro` → `INSERT ... ON DUPLICATE KEY UPDATE` como o ALESYS
2. `NfceId` na coluna `NfceId`; `Protocolo` só para o protocolo da SEFAZ
3. Mapear as 16 formas de pagamento (tabela do `emitir_nfce.php`), fallback `99`
4. CFOP: bloquear como o ALESYS, em vez de assumir `5102`
5. Gravar `Pedidos.Cliente` no `createOrder` e reler dele na emissão

### Etapa 2 — emissão por consulta ativa (1 PR) — ✅ ENTREGUE (PR #2, `33aa366`)

6. `fiscalPoller` com máquina de estados e backoff (`docs/integracao-nfce.md` §3)
7. `PROCESSADO` e `AUTORIZADA` ambos como autorizada
8. Estado terminal `indeterminate` com botão "Consultar situação"
9. Remover o servidor da 3010
10. Gravar `DadosImpressao` e `XmlContingencia`
11. Conciliação no boot via `getPendentes()`

### Etapa 3 — a venda fica completa (2-3 PRs, com UI)

12. Pedido só nasce com o primeiro item; "Limpar" **cancela** o pedido no banco
13. Quantidade e observação por item
14. Busca por código de barras
15. Desconto/acréscimo e taxa de serviço no payload (`vDesc` real no cupom)

### Etapa 4 — caixa e acompanhamento

16. Vincular venda ao `FechamentosCaixa` aberto (requer coluna nova ou tabela de vínculo — migration no ALESYS)
17. Tela de "Pedidos Abertos" e retomada de pedido
18. Cancelamento de NFC-e pela tela (`POST /nfce/{id}/cancelar`)

### Etapa 5 — fiscal de verdade

19. `IBSCBS`/`IS` no payload e no ALENFE
20. Motor tributário por item (CST/CSOSN, PIS/COFINS)

---

## 7. Furos do lado PHP (achados de leitura, não corrigidos)

- **`save_venda.php` (`montarPayloadNFe`)** faz `JOIN Produtos p ON p.Codigo = i.CardapioId` — `ItensPedido.CardapioId` aponta para `Cardapio.Id`, não para `Produtos.Codigo`. O payload gravado em `Pedidos.XMLNFe` sai vazio quando os IDs divergem. **Ninguém consome esse `XMLNFe`**, então é código morto e enganoso.
- **`configs/alenfe-example.php`** versiona `ALENFE_API_KEY_FALLBACK` e `ALENFE_WEBHOOK_TOKEN_FALLBACK` com valores **reais** num repositório público.
- **Login**: o ALESYS usa `hash_hmac('sha256', $password, CHAVE_SECRETA . $Salt)`; o AlePDV faz `HMAC(secret + Salt, senha)` — a **ordem dos argumentos está invertida**. Se o PDV autentica hoje, é porque o `chave_secreta` configurado compensa.
- **`Praticamente nenhum código PHP usa `ItensPedido.TipoItem`** — a coluna é preenchida pelo `save_venda.php` e ignorada no resto.
- **`Clientes`** (nome/CPF/email/telefone) existe e ninguém usa — o PDV só guarda uma string de CPF em `Pedidos.Cliente`.

---

## 8. Validação no sandbox

```bash
cd AlePDV
npm install
npm test        # 45/45 máquina de estados + 22/22 poller
npm run typecheck
npm run build
```

Situação em 04/12/2026, na `main` @ `e9d51ff`: `tsc` do main e do renderer com
exit 0 (o renderer falhava com 2 erros antes do PR #2), as duas suítes verdes e
`vite build` ok.

As suítes rodam **sem SEFAZ, sem MySQL e sem display**: compilam o código real
em `tmp/` e substituem apenas `electron`, `axios` e os repositórios por stubs.

Não sobe o app completo aqui (precisa de display + MySQL do ALESYS); runtime valida na máquina do David.