/**
 * Formas de pagamento do PDV → tabela `tPag` da NFC-e.
 *
 * `Pagamentos.FormaPagamento` é o enum
 * `('dinheiro','cartao_credito','cartao_debito','pix','vale','outros')`,
 * e o ALESYS aceita as 16 formas abaixo no emitir_nfce.php. Antes o AlePDV
 * mapeava apenas 4 e lançava erro nas demais — uma venda com vale ficava com
 * o pagamento registrado, o pedido fechado e nenhuma nota emitida.
 *
 * Regra: nunca lançar erro por forma desconhecida. Cai em `99` (Outros).
 */

export const FORMA_PAGAMENTO_ALENFE: Record<string, string> = {
    dinheiro: '01',
    cheque: '02',
    cartao_credito: '03',
    cartao_debito: '04',
    credito_loja: '05',
    vale_alimentacao: '10',
    vale_refeicao: '11',
    vale: '11',
    vale_presente: '12',
    vale_combustivel: '13',
    duplicata: '14',
    boleto: '15',
    deposito: '16',
    pix: '17',
    transferencia: '18',
    fidelidade: '19',
    outros: '99',
};

export const ROTULO_FORMA_PAGAMENTO: Record<string, string> = {
    '01': 'Dinheiro',
    '02': 'Cheque',
    '03': 'Cartão de Crédito',
    '04': 'Cartão de Débito',
    '05': 'Crédito Loja',
    '10': 'Vale Alimentação',
    '11': 'Vale Refeição',
    '12': 'Vale Presente',
    '13': 'Vale Combustível',
    '14': 'Duplicata Mercantil',
    '15': 'Boleto Bancário',
    '16': 'Depósito Bancário',
    '17': 'PIX',
    '18': 'Transferência Bancária',
    '19': 'Fidelidade',
    '99': 'Outros',
};

function normalizar(forma: string): string {
    return String(forma ?? '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[\s-]+/g, '_');
}

/** Código `tPag` (2 dígitos) — fallback 99 em vez de erro. */
export function codigoFormaPagamento(forma: string): string {
    const chave = normalizar(forma);
    return FORMA_PAGAMENTO_ALENFE[chave] ?? '99';
}

export function rotuloFormaPagamento(codigo: string): string {
    return ROTULO_FORMA_PAGAMENTO[String(codigo)] ?? 'Outros';
}
