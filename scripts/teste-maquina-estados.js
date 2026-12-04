/**
 * Prova a maquina de estados da consulta ativa sem SEFAZ e sem MySQL.
 *
 * Roda o codigo real de src/main/fiscal/alenfeStatus.ts e cupom.ts (compilados
 * em tmp/) contra um ALENFE stub local, e verifica os status do contrato
 * mais a sequencia de polling.
 *
 *   node scripts/teste-maquina-estados.js
 */
const http = require('http');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const RAIZ = path.resolve(__dirname, '..');
// Trabalha em tmp/ (disco local). Usa --rootDir para o tsc nao espelhar o
// caminho absoluto: sem ele, a saida vai para <outDir>/home/.../src/...
const OUT = path.join(RAIZ, 'tmp', 'teste-estados');

// -- compila so os modulos puros (sem electron) --
function compilar() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  // Fonte do bundle ao lado dos modulos: o tsc nao reescreve caminho
  // absoluto, entao o require resultante nao resolveria.
  const entrada = path.join(RAIZ, 'src', 'teste-estados.entry.ts');
  fs.writeFileSync(entrada, `
export { classificarStatus, statusVendasNfce, statusParaPedido } from './main/fiscal/alenfeStatus';
export { montarCupom } from './main/fiscal/cupom';
export { codigoFormaPagamento, rotuloFormaPagamento } from './main/fiscal/formaPagamento';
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
  return require(path.join(OUT, 'teste-estados.entry.js'));
}

const { classificarStatus, statusVendasNfce, montarCupom, codigoFormaPagamento, statusParaPedido } = compilar();

let falhas = 0;
let testes = 0;
function ok(cond, nome, detalhe) {
  testes += 1;
  if (cond) { console.log(`  ok   ${nome}`); return; }
  falhas += 1;
  console.log(`  FALHA ${nome}${detalhe ? ` — ${detalhe}` : ''}`);
}

console.log('\n1. Classificacao dos status do ALENFE');
const esperado = {
  PENDENTE: 'em_andamento',
  PROCESSANDO: 'em_andamento',
  XML_GERADO: 'em_andamento',
  ASSINADA: 'em_andamento',
  ENVIADA: 'em_andamento',
  AUTORIZADA: 'autorizada',
  PROCESSADO: 'autorizada',      // <- o caso que travava o caixa
  CONTINGENCIA: 'contingencia',
  REJEITADA: 'nao_autorizada',
  CANCELADA: 'nao_autorizada',
  ERRO: 'nao_autorizada',
};
for (const [status, classe] of Object.entries(esperado)) {
  ok(classificarStatus(status) === classe, `${status} -> ${classe}`, `obtido: ${classificarStatus(status)}`);
}
ok(classificarStatus('') === 'em_andamento', 'status vazio nao e tratado como final');
ok(classificarStatus('LIXO_DESCONHECIDO') === 'em_andamento', 'status desconhecido nao e tratado como final');
ok(classificarStatus('processado') === 'autorizada', 'case-insensitive');

console.log('\n2. Traducao para o enum de VendasNFCE.Status');
ok(statusVendasNfce('PROCESSADO') === 'AUTORIZADA', 'PROCESSADO grava AUTORIZADA');
ok(statusVendasNfce('AUTORIZADA') === 'AUTORIZADA', 'AUTORIZADA grava AUTORIZADA');
ok(statusVendasNfce('CONTINGENCIA') === 'CONTINGENCIA', 'CONTINGENCIA');
ok(statusVendasNfce('REJEITADA') === 'REJEITADA', 'REJEITADA');
ok(statusVendasNfce('CANCELADA') === 'CANCELADA', 'CANCELADA');
ok(statusVendasNfce('ERRO') === 'ERRO', 'ERRO');
ok(statusVendasNfce('ENVIADA') === 'ENVIADA', 'ENVIADA (em andamento) grava ENVIADA');

console.log('\n3. Pedidos.StatusNFe (enum pendente|emitindo|emitida|erro)');
ok(statusParaPedido('PROCESSADO') === 'emitida', 'PROCESSADO -> emitida');
ok(statusParaPedido('AUTORIZADA') === 'emitida', 'AUTORIZADA -> emitida');
ok(statusParaPedido('REJEITADA') === 'erro', 'REJEITADA -> erro');
ok(statusParaPedido('ENVIADA') === 'emitindo', 'ENVIADA -> emitindo');

console.log('\n4. Formas de pagamento (16, com fallback 99)');
ok(codigoFormaPagamento('dinheiro') === '01', 'dinheiro -> 01');
ok(codigoFormaPagamento('vale') === '11', 'vale -> 11 (antes lancava erro)');
ok(codigoFormaPagamento('Vale Refeicao') === '11', 'com acento e espaco -> 11');
ok(codigoFormaPagamento('outros') === '99', 'outros -> 99');
ok(codigoFormaPagamento('forma_inexistente') === '99', 'desconhecida -> 99, nunca erro');
ok(codigoFormaPagamento('') === '99', 'vazia -> 99');

console.log('\n5. Cupom montado SEM xmlImpressao (caso PROCESSADO hoje)');
const payload = {
  itens: [{ codigo: '7', descricao: 'Suco', ncm: '22021000', cfop: '5102', unidade: 'UN', quantidade: 2, valorUnitario: 5.5, valorTotal: 11 }],
  pagamentos: [{ formaPagamento: '01', valor: 11 }],
};
const semXml = montarCupom(42, 'PROCESSADO', {
  id: 900, numero: '123', serie: 1, chaveAcesso: '53241234567890123456789012345678901234567890',
  protocolo: '153000000000001', valorNota: 11, dataAutorizacao: '2026-12-02T18:30:00-03:00',
  xmlImpressao: null,
}, payload, { RazaoSocial: 'ALECRIM LTDA', Cnpj: '12345678000199' }, '2');

ok(semXml.chaveAcesso.length === 44, 'chave de acesso preenchida sem XML', semXml.chaveAcesso);
ok(semXml.protocolo === '153000000000001', 'protocolo preenchido sem XML');
ok(semXml.emitente.razaoSocial === 'ALECRIM LTDA', 'emitente vem da tabela Empresa');
ok(semXml.itens.length === 1, 'itens vem do payload gravado');
ok(semXml.pagamentos[0].descricao === 'Dinheiro', 'pagamento traduzido (01 -> Dinheiro)');
ok(semXml.totais.vNF === 11, 'total calculado');
ok(semXml.qrCode === null, 'QR Code e null quando nao ha XML (a tela avisa, nao quebra)');

console.log('\n6. Cupom montado COM xmlImpressao (preferencia pelo XML)');
const xml = `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe53241234567890123456789012345678901234567890"><ide><nNF>456</nNF><serie>1</serie><dhEmi>2026-12-02T19:00:00-03:00</dhEmi><tpAmb>1</tpAmb></ide><emit><CNPJ>99999999000199</CNPJ><xNome>RAZAO DO XML</xNome></emit><total><ICMSTot><vProd>11.00</vProd><vNF>11.00</vNF></ICMSTot></total></infNFe><infNFeSupl><qrCode>http://qr.exemplo/abc</qrCode><urlChave>http://consulta.exemplo</urlChave></infNFeSupl><protNFe><infProt><nProt>135240000000001</nProt></infProt></protNFe></nfeProc>`;
const comXml = montarCupom(43, 'AUTORIZADA', { id: 901, xmlImpressao: xml, valorNota: 11 }, payload, null, '1');
ok(comXml.chaveAcesso === '53241234567890123456789012345678901234567890', 'chave vem do XML (atributo Id)');
ok(comXml.qrCode === 'http://qr.exemplo/abc', 'QR Code extraido do XML');
ok(comXml.emitente.razaoSocial === 'RAZAO DO XML', 'emitente vem do XML quando disponivel');
ok(comXml.ambiente === '1', 'ambiente vem do XML');
ok(comXml.numero === '456', 'numero vem do XML');

console.log('\n7. Janela de polling: comportamento contra ALENFE stub');
(async () => {
  const respostas = [
    { status: 'PENDENTE' },
    { status: 'PROCESSANDO' },
    { status: 'PROCESSADO' },   // o caso real que travava
  ];
  let chamadas = 0;
  const servidor = http.createServer((req, res) => {
    const i = Math.min(chamadas, respostas.length - 1);
    chamadas += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, nota: { id: 1, numero: 10, serie: 1, ...respostas[i], chaveAcesso: '1'.repeat(44), protocolo: '153', valorNota: 11 } }));
  });

  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  const porta = servidor.address().port;

  // simula a sequencia que o poller faria
  const axios = require(path.join(RAIZ, 'node_modules/axios'));
  const sequencia = [];
  for (let i = 0; i < 3; i++) {
    const { data } = await axios.get(`http://127.0.0.1:${porta}/nfce/1/consulta`);
    sequencia.push(data.nota.status);
    const classe = classificarStatus(data.nota.status);
    if (classe !== 'em_andamento') break;
  }
  servidor.close();

  ok(sequencia.join(',') === 'PENDENTE,PROCESSANDO,PROCESSADO', 'sequencia consultada', sequencia.join(','));
  ok(classificarStatus(sequencia[sequencia.length - 1]) === 'autorizada', 'a 3a consulta encerra como autorizada (antes: travava)');

  console.log(`\n${testes - falhas}/${testes} testes passaram`);
  if (falhas > 0) process.exit(1);
})();
