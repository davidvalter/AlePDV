# Alecrim PDV

Aplicativo desktop de ponto de venda (PDV) do Alecrim Inteligente, desenvolvido para registrar vendas de produtos e pratos do cardápio. O sistema conecta-se ao banco MySQL do ALESYS e reúne em uma interface local o atendimento, a finalização de pedidos e integrações com serviços externos.

## Antes de mexer no código

Leia **`docs/estado.md`** — o retrato atual do projeto: arquitetura, a decisão de consulta ativa, o que já foi entregue, o que falta nas etapas 3 a 5 e as armadilhas de build. Evita refazer trabalho já feito.

| Documento | O que responde |
|---|---|
| [`docs/estado.md`](docs/estado.md) | Situação atual, o que falta, armadilhas de build |
| [`docs/integracao-nfce.md`](docs/integracao-nfce.md) | Contrato do ALENFE, os 9 status, a máquina de estados do polling |
| [`docs/plano-venda-nfce.md`](docs/plano-venda-nfce.md) | Contrato com o banco do ALESYS, divergências verificadas, plano em 5 etapas |

Estado resumido em 04/12/2026: **Etapas 1 e 2 entregues** (PR #2, `33aa366`) — emissão por consulta ativa, sem webhook do ALENFE e sem servidor na porta 3010; o status terminal `PROCESSADO` passou a ser reconhecido como autorizada, o que destrava o caixa. Pendentes: Etapas 3 a 5.

## Propósito

O Alecrim PDV busca agilizar o atendimento no caixa e centralizar o registro de pedidos em um aplicativo desktop. A integração com o banco já usado pelo ALESYS permite consultar o cardápio e persistir pedidos sem manter um catálogo separado no PDV. O projeto também prevê emissão de NFC-e por um serviço fiscal externo e impressão de cupom.

## Funcionalidades

- Configuração inicial da conexão MySQL, endereço base do ALESYS e chave secreta, com opção de testar a conexão.
- Autenticação de operadores consultando os usuários cadastrados no banco.
- Consulta de produtos ativos e categorias do cardápio, com carregamento e cache local de imagens.
- Abertura de pedido de balcão, inclusão e remoção de itens e cálculo do total.
- Finalização do pedido com opções de pagamento em dinheiro, cartão de crédito, cartão de débito ou Pix.
- Integração de emissão de NFC-e com o serviço ALENFE por **consulta ativa** (o PDV pergunta o resultado ao ALENFE em intervalos crescentes; não usa webhook).
- Geração e envio de cupom para impressão silenciosa.
- Handlers e repositórios para operações de caixa, empresa, pagamentos e pedidos.

## Tecnologias

- **Aplicativo desktop:** Electron 31
- **Interface:** React 18, TypeScript, Vite 5 e Tailwind CSS 3
- **Estado da interface:** Zustand
- **Acesso a dados:** MySQL por `mysql2`
- **Integração HTTP:** Axios
- **Empacotamento:** electron-builder, com configuração de instalador NSIS para Windows

## Estrutura do projeto

```text
src/
├── main/                 # Processo principal do Electron e lógica de integração
│   ├── config/           # Armazenamento local de configurações
│   ├── db/               # Conexão MySQL e repositórios de dados
│   ├── fiscal/           # Emissão fiscal, cliente ALENFE e poller de consulta
│   ├── ipc/              # Comunicação entre interface e processo principal
│   ├── printer/          # Geração e impressão de cupom
│   └── utils/            # Cache de imagens
├── preload/              # API segura exposta à interface Electron
├── renderer/             # Interface React
│   ├── components/       # Componentes de produto, categorias, carrinho e status fiscal
│   ├── pages/            # Telas de boas-vindas, configuração, login, PDV e painel
│   └── stores/           # Estado de autenticação, pedidos e produtos
└── shared/types/         # Tipos compartilhados de banco e API
```

Na raiz também ficam `package.json` e `package-lock.json` (dependências e comandos), `vite.config.ts`, `tailwind.config.ts`, `postcss.config.js` e as configurações do TypeScript.

## Instalação e execução

### Pré-requisitos

- Node.js e npm instalados. O repositório não especifica uma versão mínima.
- Acesso a uma instância MySQL com o banco e as tabelas esperadas pelo ALESYS.
- Credenciais válidas do banco. Para os fluxos correspondentes, também são necessários o endereço do ALESYS e a configuração do serviço ALENFE.

### Executar em desenvolvimento

```bash
git clone https://github.com/davidvalter/AlePDV.git
cd AlePDV
npm install
npm run dev
```

Na primeira execução, use a tela de configuração inicial para informar host, porta, banco, usuário e senha do MySQL. O nome padrão do banco é `alesys`; confirme os dados com o ambiente ALESYS utilizado. Informe também a URL base do ALESYS para carregar imagens do cardápio.

### Testes

```bash
npm test        # 45 (máquina de estados) + 22 (poller com timers reais)
npm run typecheck
```

As suítes rodam **sem SEFAZ, sem MySQL e sem display**: compilam o código real em `tmp/` e substituem apenas `electron`, `axios` e os repositórios por stubs.

### Compilar e empacotar

```bash
npm run build
npm run package
```

`npm run build` compila o processo principal e a interface. `npm run package` também aciona o electron-builder; a configuração do projeto define saída em `release/` e instalador NSIS para Windows.

## Fluxo de entrega

Branch por assunto e Pull Request para a `main` — nunca commit direto na `main`. Commits em português com prefixo convencional (`feat(nfce):`, `fix(build):`, `docs(pdv):`).

## Observações

- O projeto depende de um banco ALESYS existente. Não há scripts de criação ou migração de esquema neste repositório. Para as imagens, o banco deve ter a evolução de miniaturas centralizadas aplicada: `Produtos.ImagemId` e `Pratos.ImagemId` apontam para `Midias`, cuja coluna `CaminhoMiniatura` contém o caminho web servido pelo ALESYS. O PDV monta a URL usando a URL base configurada. Em instalações com imagens legadas, aplique a migração documentada em `database/migrar_miniaturas.php` no repositório ALESYS antes de remover as colunas antigas.
- A integração fiscal usa o ALENFE e a emissão está configurada no código para o ambiente de **homologação**. O funcionamento depende das configurações e da disponibilidade desse serviço externo.
- O aplicativo registra eventos de inicialização, catálogo, pedidos, pagamentos, emissão fiscal e falhas em `alepdv.log`, dentro da pasta `logs` do diretório de dados do Electron. No Windows em modo de desenvolvimento, o caminho normalmente é `%APPDATA%/AlePDV/logs/alepdv.log`. O botão de log no painel lateral abre a pasta e exibe o caminho exato. Os registros não incluem o payload fiscal nem credenciais.
- A tela **Pedidos Abertos** está identificada no código como em desenvolvimento. A presença de repositórios ou handlers de caixa não significa que todos esses fluxos estejam disponíveis na interface.
- O repositório inclui uma licença GNU GPL versão 3 (`LICENSE`). Consulte o arquivo para os termos completos.
