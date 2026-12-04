# Estado do AlePDV — leia isto primeiro

Documento único de situação do projeto, para que qualquer pessoa ou agent que abrir o repositório saiba **o que já foi feito, o que está valendo e o que vem agora** sem precisar de contexto de conversa.

Última atualização: **04/12/2026**, na `main` @ `e9d51ff`.

---

## 1. O que é este projeto, em três linhas

- **ALESYS** (repo `davidvalter/Alesys_ERP`) é o ERP web em PHP e o **dono do banco `alesys`**. Não altere o schema daqui.
- **AlePDV** (este repo) é o app Electron de PDV que **conecta direto no MySQL do ALESYS**. Não tem banco próprio.
- **ALENFE** (repo `davidvalter/AleNFE`) é o gateway fiscal que conversa com a SEFAZ. O AlePDV o chama por HTTP.

Regra estrutural: **o schema não é do AlePDV**. Toda coluna tocada tem de existir em `Alesys_ERP/database/Alesys_Schema.sql`.

## 2. Onde está a documentação

| Documento | O que responde |
|---|---|
| `docs/integracao-nfce.md` | Como o AlePDV emite NFC-e: contrato do ALENFE, os 9 status, a máquina de estados do polling, idempotência, critérios de aceite |
| `docs/plano-venda-nfce.md` | Contrato com o banco do ALESYS, as divergências verificadas e o plano em 5 etapas |
| `docs/estado.md` (este) | O que já foi entregue, o que está pendente e as armadilhas de build |

Leia os dois primeiros antes de mexer em código fiscal. Eles citam arquivo e linha do ALENFE e do ALESYS.

## 3. Decisão de arquitetura que está valendo (02/12/2026)

O AlePDV é **independente do ALESYS para emitir nota** e **não usa o webhook do ALENFE**.

O webhook (`webhookConfig` é único por `empresaId`) continua apontando para `https://alesys.alecriminteligente.com.br/api/webhook_nfce.php`. O AlePDV descobre o resultado assim:

```
POST /nfce/criar          -> devolve o id da nota no ALENFE
GET  /nfce/{id}/consulta  -> polling com intervalo crescente até estado terminal
```

Sem servidor HTTP local. A porta 3010 **não existe mais** no código; não a reintroduza.

Consequência: o AlePDV **precisa gravar `DadosImpressao`** sozinho, porque é o PDV web do ALESYS que lê esse campo em `status_nfce.php`. Se não gravar, o cupom abre vazio na tela web.

## 4. O bug que motivou tudo (não desfaça)

`nfce-worker.ts` do ALENFE grava `AUTORIZADA` e **em seguida sobrescreve com `PROCESSADO`**. Portanto:

> **O status terminal de uma nota autorizada é `PROCESSADO`, não `AUTORIZADA`.**

O código antigo só tratava `AUTORIZADA|REJEITADA|CONTINGENCIA|ERRO|CANCELADA` como final. `PROCESSADO` caía em `continue`, consultava até estourar 120 s, e o caixa ficava em `fiscalStatus = 'sent'` **para sempre** — nota autorizada na SEFAZ, pendente na tela, e o operador só saía reiniciando o app.

Estados locais hoje (`src/shared/types/api.ts`):

```
idle | processing | polling | authorized | contingency | rejected | indeterminate
```

`indeterminate` é o que impede a tela de travar quando a janela de consulta esgota. Ele tem "Consultar situação" e "Prosseguir sem o cupom".

## 5. O que já está entregue

### PR #2 — `33aa366` — Etapas 1 e 2 do plano

**Etapa 1 — falar a língua do banco**

- `criarRegistro` usa `INSERT ... ON DUPLICATE KEY UPDATE` contra `UNIQUE KEY uq_pedido (PedidoId)`. O retry não estoura mais `ER0900`.
- `NfceId` vai na coluna `NfceId`; `Protocolo` recebe só o protocolo da SEFAZ (antes era sobrescrito com `ALENFE:{id}`).
- `DadosImpressao` e `XmlContingencia` são gravados; `Pedidos.StatusNFe` é propagado.
- 16 formas de pagamento com fallback `99` (`formaPagamento.ts`). Antes eram 4 e `vale`/`outros` lançavam erro com o pagamento já registrado.
- CFOP ausente **bloqueia**, igual ao `emitir_nfce.php`, em vez de assumir `5102`.
- `Pedidos.Cliente` persiste o CPF/CNPJ; a emissão relê do pedido.
- Fechamento do pedido e gravação do pagamento na mesma transação.

**Etapa 2 — consulta ativa**

- `fiscalPoller.ts`: backoff 1,5 s → 15 s, janela de 5 min (`ALENFE_POLL_TIMEOUT_MS`), sem timer duplicado, cancelável no shutdown.
- `alenfeStatus.ts` centraliza a classificação de status. Não espalhe `if status === ...` pelo código; use esse módulo.
- Conciliação no boot via `fiscalRepo.getPendentes()`.
- `alenfeClient.cancelar` aponta para `POST /nfce/{id}/cancelar` (o `/api/documento/cancelar` não existe no ALENFE).
- `webhookServer.ts` deletado.

### Como validar (roda sem SEFAZ, sem MySQL e sem display)

```bash
npm install
npm test        # 45/45 (máquina de estados) + 22/22 (poller com timers reais)
npm run typecheck
npm run build
```

Resultado na `main` em 04/12/2026: `tsc` main e renderer exit 0, as duas suítes verdes, `vite build` ok.

Os testes compilam o **código real** em `tmp/` e substituem apenas `electron`, `axios` e os repositórios por stubs. Não são cópias da lógica.

## 6. O que falta — Etapas 3 a 5

Ordenado por valor. Detalhe em `docs/plano-venda-nfce.md` §6.

### Etapa 3 — a venda fica completa

1. Pedido só nasce com o primeiro item; "Limpar" **cancela** o pedido no banco (hoje só zera o carrinho local e deixa o pedido órfão).
2. Quantidade e observação por item (hoje é 1 por clique).
3. Busca por código de barras (`Produtos.CodigoBarras` existe, com índice único).
4. Desconto/acréscimo e taxa de serviço no payload (`vDesc` real no cupom).

### Etapa 4 — caixa e acompanhamento

5. Vincular a venda ao `FechamentosCaixa` aberto. **Requer migration no ALESYS** (coluna nova ou tabela de vínculo) — não é mudança só deste repo.
6. Tela "Pedidos Abertos" (hoje é placeholder) e retomada de pedido.
7. Cancelamento de NFC-e pela tela, usando `POST /nfce/{id}/cancelar`.

### Etapa 5 — fiscal de verdade

8. `IBSCBS`/`IS` no payload e no ALENFE. **IBS/CBS é obrigatório desde 03/08/2026**; hoje o AleNFE não emite esses grupos.
9. Motor tributário por item (CST/CSOSN, PIS/COFINS).

## 7. Pendências fora deste repositório (AleNFE)

Não corrija aqui — o código é do AleNFE. Registrado para não se perder:

- `GET /nfce/{id}/consulta` só preenche `xmlImpressao` quando `status === 'AUTORIZADA'`. Como o terminal é `PROCESSADO`, o XML volta `null` justamente no caso que funciona. Hoje o cupom sai pelos campos individuais e o **QR Code fica ausente**, com aviso na tela.
- `GET /nfce/{id}/consulta` está **sem autenticação**: qualquer um enumera notas pelo id.

## 8. Armadilhas de build e de teste

- **`package.json` truncado quebra tudo.** Um `package.json` começando com `package {` em vez de `{` faz qualquer comando do Node falhar com `ERR_INVALID_PACKAGE_CONFIG`. Se `npm test` morrer assim, valide o JSON antes de culpar o código.
- **Não reconstrua arquivo de memória.** Ao editar via API do GitHub, copie o conteúdo real (`git show origin/main:<arquivo>`) e confira com `git hash-object <arquivo>` contra o SHA do blob remoto. Já se perdeu um rodapé de tela assim.
- **O diff da API do GitHub vem truncado** em arquivos grandes. Confira `wc -l` antes de concluir.
- **Feche o PR e confira o que entrou na `main`.** Código mergeado não leva documentação junto automaticamente; já aconteceu de a `main` ficar sem `docs/` porque o PR que a trazia estava aberto.
- **Não há MySQL nem display no ambiente de desenvolvimento remoto.** Tudo que envolve banco ou SEFAZ valida na máquina do David.
- **Tailwind**: `tailwind.config.ts` define só `emerald`, `charcoal` e `snow`. Classes `olive-*`, `rustic-*`, `cream-*` e `wood-*` usadas nos componentes **não existem** e não geram CSS. O `bg-rustic-900` do carrinho não aplica. Isso continua pendente e não foi tocado nas Etapas 1 e 2.
