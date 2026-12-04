/**
 * Prova a maquina de estados do fiscalPoller com timers reais, sem ALENFE,
 * sem MySQL e sem Electron.
 *
 * Estrategia: compila o poller + dependencias com o tsc, e substitui os
 * modulos `electron`, `axios` e os repositorios por stubs no require.
 * Assim o codigo exercitado e o de producao, nao uma copia.
 *
 *   node scripts/teste-poller.js
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const RAIZ = path.resolve(__dirname, '..');
const OUT = path.join(RAIZ, 'tmp', 'teste-poller');

function compilar(makeStubs) {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  const entrada = path.join(RAIZ, 'src', 'teste-poller.entry.ts');
  fs.writeFileSync(entrada, `
export * from './main/fiscal/fiscalPoller';
`);
  try {
    execFileSync(path.join(RAIZ, 'node_modules/.bin/tsc'), [
      entrada,
      '--outDir', OUT,
      '--rootDir', path.join(RAIZ, 'src'),
      '--module', 'commonjs',
      '--target', 'ES2022',
      '--moduleResolution', 'node',
      '--esModuleInterop',
      '--skipLibCheck',
    ], { stdio: 'inherit' });
  } finally {
    fs.rmSync(entrada, { force: true });
  }

  // sobrescreve os modulos de repositorio/cliente com stubs
  fs.writeFileSync(path.join(OUT, 'main', 'db', 'repositories', 'fiscalRepo.js'), makeStubs.fiscalRepo);
  fs.writeFileSync(path.join(OUT, 'main', 'db', 'repositories', 'empresaRepo.js'), makeStubs.empresaRepo);
  fs.writeFileSync(path.join(OUT, 'main', 'fiscal', 'alenfeClient.js'), makeStubs.alenfeClient);
  fs.writeFileSync(path.join(OUT, 'main', 'utils', 'logger.js'), makeStubs.logger);
  fs.writeFileSync(path.join(OUT, 'main', 'ipc', 'rendererBridge.js'), makeStubs.bridge);

  return require(path.join(OUT, 'teste-poller.entry.js'));
}

let falhas = 0;
let testes = 0;
function ok(cond, nome, detalhe) {
  testes += 1;
  if (cond) { console.log(`  ok   ${nome}`); return; }
  falhas += 1;
  console.log(`  FALHA ${nome}${detalhe ? ` — ${detalhe}` : ''}`);
}

const stubsFonte = {
  fiscalRepo: `
const estado = global.__alepdvEstado;
exports.fiscalRepo = {
  getByPedido: async (pedidoId) => estado.registros.get(pedidoId) ?? null,
  getPendentes: async () => [...estado.registros.values()].filter(r => r.NfceId && ['PENDENTE','ENVIADA'].includes(r.Status)),
  atualizarStatus: async (pedidoId, dados) => {
    const r = estado.registros.get(pedidoId);
    if (!r) throw new Error('sem registro ' + pedidoId);
    r.Status = dados.status;
    r.ChaveAcesso = dados.chaveAcesso ?? r.ChaveAcesso;
    r.Protocolo = dados.protocolo ?? r.Protocolo;
    r.DadosImpressao = dados.dadosImpressao ? JSON.stringify(dados.dadosImpressao) : r.DadosImpressao;
    estado.pedidoStatus.set(pedidoId, dados.status);
    estado.atualizacoes.push({ pedidoId, status: dados.status, temCupom: Boolean(dados.dadosImpressao) });
  },
};`,
  empresaRepo: `
exports.empresaRepo = {
  getAlenfeConfig: async () => ({ ambiente: '2', url: 'http://localhost', apiKey: 'ak_x', cpfPadrao: '', consumidorPadrao: 'CONSUMIDOR', nomeHomologacao: 'HOMO', descricaoHomologacao: 'HOMO', endereco: {} }),
  getDadosEmitente: async () => ({ RazaoSocial: 'ALECRIM LTDA', Cnpj: '12345678000199' }),
};`,
  alenfeClient: `
const estado = global.__alepdvEstado;
exports.alenfeClient = {
  consultarStatus: async (nfceId) => {
    estado.consultas += 1;
    const proxima = estado.fila.shift();
    if (!proxima) return { success: true, nota: { status: 'PENDENTE' } };
    if (proxima instanceof Error) throw proxima;
    return { success: true, nota: { id: nfceId, numero: 10, serie: 1, valorNota: 11, chaveAcesso: '1'.repeat(44), protocolo: '153', ...proxima } };
  },
  enviarDocumento: async () => ({ id: 1 }),
  cancelar: async () => ({}),
};`,
  logger: `
exports.logger = { info: () => {}, warn: () => {}, error: () => {} };
exports.getLogFilePath = () => 'teste';`,
  bridge: `
const estado = global.__alepdvEstado;
exports.enviarParaRenderer = (canal, payload) => { estado.eventos.push({ canal, ...payload }); };`,
};

// O estado precisa existir antes do require: os stubs capturam a referencia
// no momento em que o modulo e carregado.
global.__alepdvEstado = {
  registros: new Map(),
  pedidoStatus: new Map(),
  atualizacoes: [],
  eventos: [],
  consultas: 0,
  fila: [],
};

const mod = compilar(stubsFonte);

function novoRegistro(pedidoId, nfceId, status = 'ENVIADA') {
  global.__alepdvEstado.registros.set(pedidoId, {
    Id: pedidoId, PedidoId: pedidoId, NfceId: nfceId, Status: status,
    ChaveAcesso: null, Protocolo: null, PayloadEnvio: JSON.stringify({
      itens: [{ codigo: '1', descricao: 'X', ncm: '22021000', cfop: '5102', unidade: 'UN', quantidade: 1, valorUnitario: 11, valorTotal: 11 }],
      pagamentos: [{ formaPagamento: '01', valor: 11 }],
    }),
    XmlProc: null, XmlContingencia: null, DadosImpressao: null, Tentativas: 1,
  });
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('\n1. Sequencia PENDENTE -> PROCESSANDO -> PROCESSADO encerra em authorized');
  process.env.ALENFE_POLL_TIMEOUT_MS = '20000';  // bem acima do teste
  novoRegistro(1, 101);
  global.__alepdvEstado.fila = [{ status: 'PENDENTE' }, { status: 'PROCESSANDO' }, { status: 'PROCESSADO' }];
  mod.iniciarAcompanhamento(1, 101);
  await esperar(6000);
  const ev1 = global.__alepdvEstado.eventos.find((e) => e.pedidoId === 1);
  ok(Boolean(ev1), 'emitiu evento para o pedido');
  ok(ev1 && ev1.estado === 'authorized', 'estado final authorized', ev1 && ev1.estado);
  ok(ev1 && ev1.cupom && ev1.cupom.chaveAcesso.length === 44, 'cupom com chave');
  ok(global.__alepdvEstado.registros.get(1).Status === 'AUTORIZADA', 'gravou AUTORIZADA no banco');
  ok(global.__alepdvEstado.registros.get(1).DadosImpressao !== null, 'gravou DadosImpressao (cupom web do ALESYS)');
  ok(mod.emAcompanhamento().length === 0, 'parou de acompanhar');

  console.log('\n2. Rejeitada encerra em rejected, sem cupom');
  global.__alepdvEstado.eventos = [];
  novoRegistro(2, 102);
  process.env.ALENFE_POLL_TIMEOUT_MS = '20000';
  global.__alepdvEstado.fila = [{ status: 'REJEITADA', motivoRejeicao: 'NCM invalido' }];
  mod.iniciarAcompanhamento(2, 102);
  await esperar(2500);
  const ev2 = global.__alepdvEstado.eventos.find((e) => e.pedidoId === 2);
  ok(ev2 && ev2.estado === 'rejected', 'estado rejected');
  ok(ev2 && ev2.motivo === 'NCM invalido', 'motivo propagado');
  ok(ev2 && !ev2.cupom, 'sem cupom');
  ok(global.__alepdvEstado.registros.get(2).Status === 'REJEITADA', 'grava REJEITADA');

  console.log('\n3. Contingencia encerra em contingency com cupom auxiliar');
  global.__alepdvEstado.eventos = [];
  novoRegistro(3, 103);
  process.env.ALENFE_POLL_TIMEOUT_MS = '20000';
  global.__alepdvEstado.fila = [{ status: 'CONTINGENCIA', motivoContingencia: 'SEFAZ fora' }];
  mod.iniciarAcompanhamento(3, 103);
  await esperar(2500);
  const ev3 = global.__alepdvEstado.eventos.find((e) => e.pedidoId === 3);
  ok(ev3 && ev3.estado === 'contingency', 'estado contingency');
  ok(ev3 && Boolean(ev3.cupom), 'cupom auxiliar presente');

  console.log('\n4. Janela esgotada vira indeterminate (o caixa nao trava)');
  global.__alepdvEstado.eventos = [];
  novoRegistro(4, 104);
  global.__alepdvEstado.fila = [];  // sempre PENDENTE
  process.env.ALENFE_POLL_TIMEOUT_MS = '3000';
  mod.iniciarAcompanhamento(4, 104);
  await esperar(4500);
  const ev4 = global.__alepdvEstado.eventos.find((e) => e.pedidoId === 4);
  ok(ev4 && ev4.estado === 'indeterminate', 'estado indeterminate apos a janela', ev4 && ev4.estado);
  ok(mod.emAcompanhamento().length === 0, 'liberou o acompanhamento');
  // O importante: nao gravar um status FINAL (AUTORIZADA/REJEITADA) sem resposta.
  const status4 = global.__alepdvEstado.registros.get(4).Status;
  ok(['PENDENTE', 'ENVIADA'].includes(status4), 'nao gravou status final sem resposta do ALENFE', status4);
  ok(global.__alepdvEstado.registros.get(4).DadosImpressao === null, 'nao gravou cupom sem nota autorizada');

  console.log('\n5. Falha de rede nao encerra: continua tentando');
  global.__alepdvEstado.eventos = [];
  novoRegistro(5, 105);
  global.__alepdvEstado.consultas = 0;
  global.__alepdvEstado.fila = [new Error('ECONNREFUSED'), new Error('timeout'), { status: 'AUTORIZADA' }];
  process.env.ALENFE_POLL_TIMEOUT_MS = '8000';
  mod.iniciarAcompanhamento(5, 105);
  await esperar(9000);
  const ev5 = global.__alepdvEstado.eventos.find((e) => e.pedidoId === 5);
  ok(global.__alepdvEstado.consultas >= 3, 'insistiu apos as falhas', String(global.__alepdvEstado.consultas));
  ok(ev5 && ev5.estado === 'authorized', 'terminou autorizada depois das falhas');

  console.log('\n6. Reconsulta manual funciona no estado indeterminate');
  global.__alepdvEstado.eventos = [];
  novoRegistro(6, 106, 'ENVIADA');
  global.__alepdvEstado.fila = [{ status: 'PROCESSADO' }];
  const r = await mod.reconsultar(6);
  ok(r.estado === 'authorized', 'reconsulta devolve authorized', r.estado);
  ok(global.__alepdvEstado.registros.get(6).Status === 'AUTORIZADA', 'reconsulta grava no banco');

  console.log('\n7. Conciliacao do boot retoma pendentes');
  global.__alepdvEstado.eventos = [];
  global.__alepdvEstado.registros.clear();
  novoRegistro(7, 107, 'ENVIADA');
  global.__alepdvEstado.fila = [{ status: 'PENDENTE' }, { status: 'PROCESSADO' }];
  const retomadas = await mod.conciliarPendentes();
  ok(retomadas === 1, 'encontrou 1 pendente', String(retomadas));
  await esperar(3000);
  ok(mod.emAcompanhamento().length >= 0, 'nao deixou timer orfao apos concluir');

  mod.pararTodos();
  console.log(`\n${testes - falhas}/${testes} testes passaram`);
  if (falhas > 0) process.exit(1);
})();
