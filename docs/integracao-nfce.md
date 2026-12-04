# Integração NFC-e — AlePDV independente do ALESYS, por consulta ativa

**Status:** especificação aprovada em 02/12/2026
**Decisão do David:** o AlePDV precisa ser independente do ALESYS para gerar notas, **mas não vai usar o webhook do ALENFE**.
**Contexto:** o webhook do ALENFE está configurado para `https://alesys.alecriminteligente.com.br/api/webhook_nfce.php` e continuará assim. Não se aplica ao AlePDV.

---

## 1. A definição, em uma frase

O AlePDV envia a nota ao ALENFE e **descobre o resultado sozinho**, consultando o ALENFE em intervalos crescentes até obter um estado terminal. Nenhuma dependência de HTTP do ALESYS, nenhum servidor de webhook local.

```
AlePDV ──POST /nfce/criar──────────▶ ALENFE ──▶ SEFAZ
   │                                    │
   │◀──GET /nfce/{id}/consulta──────────┘
   │        (a cada N segundos, até terminal)
   │
   └──grava VendasNFCE + Pedidos.StatusNFe no MySQL do ALESYS (banco, não HTTP)
```

### O que "independente" significa aqui

| Dependência | Hoje | Depois |
|---|---|---|
| MySQL do ALESYS | sim | **sim** — é o schema, não tem como evitar |
| HTTP para `alesys.alecriminteligente.com.br` | não usa | **não usa** |
| Webhook do ALENFE → PHP | não recebe (aponta para o PHP) | **não usa, decisão mantida** |
| Servidor HTTP local do PDV (porta 3010) | sobe e nunca é chamado | **remove** |
| ALENFE `POST /nfce/criar` | usa | usa |
| ALENFE `GET /nfce/{id}/consulta` | usa, mas errado | usa, corrigido |

---

## 2. O contrato real do ALENFE (verificado no código, `davidvalter/AleNFE@983fb9c`)

### 2.1 Envio — `POST /nfce/criar`

Autenticado por `x-api-key`. Retorna `201 { success: true, id }`.

Corpo validado por TypeBox (`src/modules/fiscal/dto/nfce-input.dto.ts`), com `additionalProperties: false` em todos os níveis:

```jsonc
{
  "cliente": {
    "cpfCnpj": "12345678901",          // ^\d{11}$ ou ^\d{14}$
    "nome": "CONSUMIDOR FINAL",
    "endereco": {                       // TODOS obrigatórios, string
      "logradouro": "...", "numero": "0", "bairro": "...",
      "cidade": "...", "uf": "DF", "cep": "00000000"   // cep ^\d{8}$, uf 2 chars
    }
  },
  "itens": [{
    "codigo": "12", "descricao": "...",
    "ncm": "12345678",                  // ^\d{8}$
    "cfop": "5102",                     // ^\d{4}$
    "unidade": "UN",
    "quantidade": 1,                    // > 0
    "valorUnitario": 10.00,             // > 0
    "valorTotal": 10.00,                // deve ser quantidade*valorUnitario - valorDesconto (±0,001)
    "cest": "1234567",                  // opcional ^\d{7}$
    "csosn": "102",                     // opcional ^\d{3}$
    "orig": "0",                        // opcional [0-2]
    "cstPIS": "01", "cstCOFINS": "01",  // opcional ^\d{2}$
    "aliquotaICMS": 0,                  // opcional 0..100
    "valorDesconto": 0                  // opcional >= 0
  }],
  "pagamentos": [{ "formaPagamento": "01", "valor": 10.00 }]  // ^\d{2}$, > 0
}
```

**`empresaId` não deve ser enviado.** O middleware `apiKeyAuth` resolve a empresa pela API key e sobrescreve o campo (`empresaId: empresa.id`). Enviar um valor é inútil e, em caso de divergência, engana quem lê o código.

### 2.2 Consulta — `GET /nfce/{id}/consulta`

**Sem autenticação hoje.** Resposta:

```jsonc
{ "success": true, "nota": {
    "id": 123, "numero": 45, "serie": 1,
    "status": "PROCESSADO",
    "chaveAcesso": "5324...", "protocolo": "153...",
    "tpEmis": 1,
    "motivoRejeicao": null, "motivoContingencia": null,
    "dataEmissao": "...", "dataAutorizacao": "...", "dataContingencia": null,
    "valorNota": 10.00,
    "xmlImpressao": "<nfeProc>...</nfeProc>"   // ← ver 2.4
}}
```

### 2.3 O conjunto de status — e o problema

Do schema Prisma (`NFeSaida`), do comment no model, do worker e do send service:

| Status | Quem grava | É final? | Significa autorizada? |
|---|---|---|---|
| `PENDENTE` | criação | não | — |
| `PROCESSANDO` | lock do worker | não | — |
| `XML_GERADO`, `ASSINADA`, `ENVIADA` | etapas internas (citadas no lock) | não | — |
| `AUTORIZADA` | `nfce-send.service.ts` | sim | **sim** |
| `PROCESSADO` | `nfce-worker.ts` **depois** de autorizar | sim | **sim** |
| `CONTINGENCIA` | `nfce-contingencia.service.ts` | sim | não (nota auxiliar) |
| `REJEITADA` | send service | sim | não |
| `CANCELADA` | cancelamento | sim | não |
| `ERRO` | erros não repetíveis | sim | não |

> **`PROCESSADO` é o status terminal de uma nota autorizada com sucesso.** O worker grava `AUTORIZADA` no send service e logo depois sobrescreve com `PROCESSADO` (`nfce-worker.ts`, passo `resultado.success`). Isso está documentado no próprio `dashboard.routes.ts` do ALENFE ("uma nota autorizada com sucesso acaba com status `PROCESSADO`, não `AUTORIZADA`").

**Este é o bug que produz o travamento em produção.** O AlePDV hoje considera terminal só:

```ts
const estadosFinais = new Set(['AUTORIZADA', 'REJEITADA', 'CONTINGENCIA', 'ERRO', 'CANCELADA']);
```

`PROCESSADO` não está na lista → cai em `continue` → continua consultando → estoura os 120 s → `poll_timeout` → o PDV fica em `fiscalStatus = 'sent'` **para sempre**, sem cupom, sem botão de novo pedido. Uma nota **autorizada na SEFAZ** aparece como pendente no caixa.

O conjunto correto:

```ts
// final + autorizada
const AUTORIZADA = new Set(['AUTORIZADA', 'PROCESSADO']);
// final + não autorizada
const NAO_AUTORIZADA = new Set(['REJEITADA', 'CANCELADA', 'ERRO']);
// contingência (nota auxiliar, imprimível, exige regularização)
const CONTINGENCIA = new Set(['CONTINGENCIA']);
// não final — continua consultando
const EM_ANDAMENTO = new Set(['PENDENTE', 'PROCESSANDO', 'XML_GERADO', 'ASSINADA', 'ENVIADA']);
```

### 2.4 `xmlImpressao` volta vazio em nota autorizada

Na rota `/nfce/:id/consulta`:

```ts
if (nota.status === 'AUTORIZADA' && nota.xmlProc) xmlImpressao = nota.xmlProc;
else if (nota.status === 'CONTINGENCIA' && nota.xmlContingencia) xmlImpressao = nota.xmlContingencia;
```

Como o status final é `PROCESSADO`, **`xmlImpressao` é `null` exatamente no caso que funciona.** Sem XML não há chave, protocolo, QR Code nem totais para o cupom.

São dois defeitos no ALENFE, não no AlePDV:

- **A-1** — `/consulta` precisa tratar `PROCESSADO` como autorizada ao escolher o XML.
- **A-2** — o conjunto de status precisa virar um enum com transições válidas (já previsto no laudo do ALENFE como bloqueador). Sugestão: `PROCESSADO` sai do fluxo e o terminal volta a ser `AUTORIZADA`.

Enquanto A-1 não estiver corrigido, o AlePDV tem que ser capaz de montar o cupom **sem** `xmlImpressao`, usando os campos da nota + o payload que ele mesmo gravou. Isso já é necessário hoje: é o único jeito de não depender de mais uma mudança no ALENFE.

### 2.5 Cancelamento — `POST /nfce/{id}/cancelar`

Autenticado por `x-api-key`, corpo `{ xJust }` com 15 a 255 caracteres. É o endpoint correto — o `alenfeClient.cancelarDocumento` atual aponta para `/api/documento/cancelar`, que **não existe**.

---

## 3. Máquina de estados do polling (a especificação)

### 3.1 Estados do lado do PDV

```ts
type FiscalStatus =
  | 'idle'          // nada em curso
  | 'processing'    // gravando pedido/pagamento/solicitando ao ALENFE
  | 'polling'       // aceito, consultando
  | 'authorized'    // AUTORIZADA | PROCESSADO → cupom disponível
  | 'contingency'   // CONTINGENCIA → cupom auxiliar + aviso
  | 'rejected'      // REJEITADA | ERRO | CANCELADA → mostra motivo, permite nova tentativa
  | 'indeterminate' // janela de polling esgotada sem terminal → permite reconsulta manual
```

`'indeterminate'` é o estado que falta hoje. É o que impede o caixa de travar.

### 3.2 Agendamento

Intervalos crescentes, com teto de janela:

| Tentativa | Espera antes | Acumulado |
|---|---|---|
| 1 | 1,5 s | 1,5 s |
| 2–3 | 2 s | 5,5 s |
| 4–5 | 3 s | 11,5 s |
| 6 | 4 s | 15,5 s |
| 7 | 5 s | 20,5 s |
| 8–9 | 8 s | 36,5 s |
| 10+ | 15 s | até 5 min |

- **Janela total: 5 minutos** (configurável em `Configuracoes`, chave proposta `ALENFE_POLL_TIMEOUT_MS`, padrão 300000).
- Ao esgotar: grava `INDETERMINADO` (estado local, não no banco) e libera a tela com o botão **"Consultar situação"**, que reinicia a janela.
- Se a consulta falhar por rede/5xx/timeout, **não** conta como resposta: registra no log e tenta de novo no próximo intervalo. Só `success: false` com 404 é terminal.

### 3.3 Regras de idempotência

1. **Uma linha por pedido.** `VendasNFCE` tem `UNIQUE KEY uq_pedido (PedidoId)`. Toda gravação é `INSERT ... ON DUPLICATE KEY UPDATE` (é o que o `emitir_nfce.php` do ALESYS faz).
2. **Nunca reenviar por cima de uma emissão em andamento.** Antes de `POST /nfce/criar`, ler a linha do pedido:
   - `NfceId` preenchido e status em `PENDENTE|ENVIADA` → **não reenviar**, apenas retomar o polling.
   - `NfceId` preenchido e status final autorizado → **não reenviar**, mostrar cupom.
   - status `REJEITADA|ERRO` → pode reenviar (é o "TENTAR NOVAMENTE").
   - sem linha → `INSERT` e enviar.
3. **`NfceId` vai na coluna `NfceId`.** `Protocolo` é `varchar(20)` e guarda o protocolo da SEFAZ — não `ALENFE:{id}`. Sequstrar essa coluna quebra a correlação do webhook do PHP quando ele atualiza a mesma linha.
4. **Retomar no boot.** Ao iniciar, buscar `VendasNFCE` com `Status = 'ENVIADA'` e `NfceId IS NOT NULL` e retomar o polling de cada uma. Isso resolve o caso de o app fechar no meio da emissão.

### 3.4 Gravação do resultado

Ao receber estado terminal, numa única transação:

1. `UPDATE VendasNFCE` — `NfceId`, `ChaveAcesso`, `Protocolo`, `Status`, `MotivoRejeicao`, `XmlProc`, `XmlContingencia`, `DadosImpressao`, `AtualizadoEm = NOW()`.
2. `UPDATE Pedidos SET StatusNFe = ?, ChaveNFe = ?, ProtocoloNFe = ?, DataEmissaoNFe = ...`.
3. Emitir o evento para o renderer.

`DadosImpressao` **precisa ser gravado** — é o que o PDV web do ALESYS lê (`status_nfce.php` devolve `dados`, e `pdv_nfce.js` renderiza). Uma nota emitida pelo AlePDV e sem `DadosImpressao` abre o cupom vazio na tela web.

Formato — idêntico ao que `extrairDadosXmlNfce()` produz no `nfce_helpers.php`:

```jsonc
{
  "chaveAcesso": "44 dígitos", "numero": "45", "serie": "1",
  "dataEmissao": "2026-12-02T18:30:00-03:00",
  "ambiente": "2",                    // 1 produção, 2 homologação
  "protocolo": "153...",
  "emitente": { "cnpj": "", "razaoSocial": "", "nomeFantasia": "", "ie": "",
                "logradouro": "", "numero": "", "bairro": "", "cidade": "", "uf": "", "cep": "" },
  "itens": [{ "codigo": "", "descricao": "", "ncm": "", "cfop": "", "unidade": "",
              "quantidade": 0, "valorUnitario": 0, "valorTotal": 0 }],
  "totais": { "vProd": 0, "vDesc": 0, "vNF": 0 },
  "pagamentos": [{ "formaPagamento": "01", "descricao": "Dinheiro", "valor": 0 }],
  "troco": 0,
  "qrCode": "", "urlChave": ""
}
```

Quando `xmlImpressao` vem: extrair dele. Quando não vem (caso `PROCESSADO` hoje): montar do payload enviado + campos da nota, e deixar `qrCode` vazio com aviso no cupom.

---

## 4. Mapa de status → efeito no PDV

| Status ALENFE | `VendasNFCE.Status` | `Pedidos.StatusNFe` | `fiscalStatus` local | Tela |
|---|---|---|---|---|
| `PENDENTE` | `PENDENTE` | `pendente` | `polling` | "Aguardando retorno" |
| `PROCESSANDO` | `ENVIADA` | `emitindo` | `polling` | "Aguardando retorno" |
| `XML_GERADO` / `ASSINADA` / `ENVIADA` | `ENVIADA` | `emitindo` | `polling` | "Aguardando retorno" |
| `AUTORIZADA` | `AUTORIZADA` | `emitida` | `authorized` | cupom + imprimir |
| **`PROCESSADO`** | **`AUTORIZADA`** | **`emitida`** | **`authorized`** | **cupom + imprimir** |
| `CONTINGENCIA` | `CONTINGENCIA` | `emitida` | `contingency` | cupom auxiliar + "Consultar situação" |
| `REJEITADA` | `REJEITADA` | `erro` | `rejected` | motivo + "Tentar novamente" |
| `ERRO` | `ERRO` | `erro` | `rejected` | motivo + "Tentar novamente" |
| `CANCELADA` | `CANCELADA` | `erro` | `rejected` | motivo |
| *(janela esgotada)* | mantém `ENVIADA` | mantém `emitindo` | `indeterminate` | "Consultar situação" |

---

## 5. O que muda no código

### 5.1 Remover

- `src/main/fiscal/webhookServer.ts` — inteiro. E a chamada `startWebhookServer(3010)` em `src/main/index.ts`.
- `onFiscalCallback` no preload deixa de existir; o renderer passa a receber evento do próprio main (`fiscal:status`), emitido pelo poller.
- `alenfeClient.cancelarDocumento` é reescrito (endpoint errado).

### 5.2 Reescrever

| Arquivo | Mudança |
|---|---|
| `main/fiscal/fiscalPoller.ts` **(novo)** | máquina de estados da seção 3, agendamento, retomada no boot, cancelamento do timer |
| `main/fiscal/fiscalService.ts` | incluir `PROCESSADO`; não reenviar o que já está em andamento; montar `DadosImpressao`; chamar o poller |
| `main/db/repositories/fiscalRepo.ts` | `INSERT ... ON DUPLICATE KEY UPDATE`; `NfceId` na coluna certa; `getPendentes()` passa a ser usado |
| `main/db/repositories/pedidoRepo.ts` | `create` grava `Pedidos.Cliente`; `fechar` recebe a forma de pagamento resolvida |
| `renderer/stores/useOrderStore.ts` | novo estado `indeterminate`; `PROCESSADO` → `authorized`; ação `reconsultar()` |
| `renderer/components/Cart.tsx` | botão "Consultar situação" no estado `indeterminate`; `TENTAR NOVAMENTE` só em `rejected` |
| `renderer/components/NfceReceiptModal.tsx` | funciona sem `xmlImpressao` (QR ausente → aviso, não quebra) |
| `main/ipc/handlers.ts` | canal `fiscal:reconsultar` |

### 5.3 Mapa de forma de pagamento

O ALENFE aceita `^\d{2}$`. Copiar a tabela do `emitir_nfce.php` (16 formas), porque o schema de `Pagamentos` tem `enum('dinheiro','cartao_credito','cartao_debito','pix','vale','outros')` e hoje só 4 funcionam:

```ts
const FORMA_PAGAMENTO_ALENFE: Record<string, string> = {
  dinheiro: '01', cheque: '02', cartao_credito: '03', cartao_debito: '04',
  credito_loja: '05', vale_alimentacao: '10', vale: '11', vale_presente: '12',
  vale_combustivel: '13', duplicata: '14', boleto: '15', deposito: '16',
  pix: '17', transferencia: '18', fidelidade: '19', outros: '99',
};
```

Fallback `99` (Outros), como o PHP — nunca `throw`. Uma venda com vale não pode ficar sem nota.

---

## 6. Pré-requisitos fora do AlePDV

| # | Item | Onde | Bloqueia? |
|---|---|---|---|
| A-1 | `/nfce/:id/consulta` devolver `xmlImpressao` quando `status === 'PROCESSADO'` | AleNFE | **sim, para o cupom sair completo** |
| A-2 | Enum de status com transições válidas (`PROCESSADO` deixa de sobrescrever `AUTORIZADA`) | AleNFE | não — mitigado pelo mapa da seção 4 |
| A-3 | Autenticar `/nfce/:id/consulta` por `x-api-key` e restringir à empresa da chave | AleNFE | não — mas hoje qualquer um enumera notas |
| B-1 | Config `ALENFE_URL` / `ALENFE_API_KEY` na tabela `Configuracoes` | ALESYS (já existe) | não |

Com A-1 pendente, o PDV ainda funciona: imprime o cupom a partir dos campos, com QR Code ausente e aviso explícito — nunca em silêncio.

---

## 7. Critérios de aceite

1. Emissão com sucesso → cupom na tela em **menos de 10 s** (média da SEFAZ), com chave, protocolo e QR Code.
2. Nota autorizada com status `PROCESSADO` → tratada como autorizada, **cupom impresso**. (Hoje: trava.)
3. SEFAZ fora por mais de 5 min → estado `indeterminate`, tela liberada, botão "Consultar situação" funcional. (**Hoje: caixa travado, só reiniciando.**)
4. Fechar o app durante a emissão e reabrir → polling retomado automaticamente, cupom aparece.
5. Clicar "TENTAR NOVAMENTE" → **nenhum erro `ER0900`**; uma linha em `VendasNFCE`, `Tentativas` incrementado.
6. Venda paga com `vale` → nota emitida com `tPag = 11`. (**Hoje: erro, pedido fechado sem nota.**)
7. Nota emitida pelo AlePDV aberta no PDV web do ALESYS → **cupom aparece preenchido** (`DadosImpressao` gravado).
8. Nenhuma conexão de entrada necessária: porta 3010 não é mais aberta; `netstat` limpo.

---

## 8. Como testar sem SEFAZ

O ALENFE roda local. Para exercitar a máquina de estados sem certificado:

```bash
# 1. emissão
curl -s -X POST http://localhost:3001/nfce/criar \
  -H 'Content-Type: application/json' -H 'x-api-key: ak_...' -d @payload.json

# 2. consulta (o que o PDV faz)
curl -s http://localhost:3001/nfce/123/consulta | jq '.nota | {status, chaveAcesso, protocolo, xmlImpressao: (.xmlImpressao|length)}'

# 3. cancelamento
curl -s -X POST http://localhost:3001/nfce/123/cancelar \
  -H 'Content-Type: application/json' -H 'x-api-key: ak_...' \
  -d '{"xJust":"Erro de operacao no caixa, cliente desistiu"}'
```

Para simular cada status sem certificado, apontar `ALENFE_URL` para um stub HTTP que responde `/nfce/{id}/consulta` com o JSON da seção 2.2 e o status desejado. O teste tem que cobrir os 9 valores da seção 4, mais 404 e timeout de rede.

---

## 9. Riscos e o que fica de fora

- **Polling no ALENFE**: cada caixa consultando a cada 2 s. Com 10 PDVs são ~5 req/s. O endpoint é um `findUnique` por id — barato. Ainda assim, o backoff crescente da seção 3.2 existe para não martelar em nota que demora.
- **`/consulta` sem auth (A-3)**: na rede local o risco é menor, mas o ALENFE está exposto. Não é bloqueador do AlePDV.
- **Numeração no retry**: reenviar para `/nfce/criar` cria uma **nova** `NFeSaida` no ALENFE (novo id, novo número). Por isso a regra 3.3.2: só reenviar quando a anterior foi rejeitada. A numeração transacional é a Fase 0 do plano do ALENFE.
- **Fora de escopo aqui**: caixa/fechamento, estoque, desconto, quantidade por item, IBSCBS. Estão em `docs/plano-venda-nfce.md`.
