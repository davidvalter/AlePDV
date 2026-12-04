/**
 * Monta o objeto `DadosImpressao` da VendasNFCE.
 *
 * O PDV web do ALESYS lê esse campo em `status_nfce.php` e renderiza o cupom
 * em `pdv_nfce.js`. O formato aqui é o mesmo que `extrairDadosXmlNfce()`
 * produz em `Alesys_ERP/public/api/nfce_helpers.php` — se divergir, uma nota
 * emitida pelo AlePDV abre o cupom quebrado na tela web.
 *
 * Duas origens de dados, nesta ordem:
 *  1. o XML de impressao, quando o ALENFE devolve (melhor fonte);
 *  2. o payload que nos mesmos enviamos + os campos da nota (quando o XML vem
 *     nulo — hoje acontece em toda nota com status PROCESSADO).
 */

import { rotuloFormaPagamento } from './formaPagamento';

export type Cupom = {
    pedidoId: number;
    status: string;
    nfceId: number | null;
    numero: string | number | null;
    serie: string | number | null;
    ambiente: string | null;
    dataEmissao: string | null;
    chaveAcesso: string;
    protocolo: string;
    motivo: string;
    xmlImpressao: string;
    qrCode: string | null;
    urlChave: string | null;
    emitente: {
        razaoSocial: string;
        nomeFantasia: string;
        cnpj: string;
        ie: string;
        logradouro: string;
        numero: string;
        bairro: string;
        cidade: string;
        uf: string;
        cep: string;
    };
    itens: any[];
    pagamentos: any[];
    totais: { vProd: number; vDesc: number; vNF: number };
    troco: number;
};

export function valorTag(xml: string, tag: string): string | null {
    if (!xml) return null;
    const match = xml.match(
        new RegExp(`<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${tag}>`, 'i')
    );
    if (!match) return null;
    return match[1]
        .replace(/<!\\[CDATA\\[|\\]\\]>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .trim();
}

/**
 * Valor de um atributo de uma tag — a chave de acesso mora em
 * `<infNFe Id="NFe44digitos">`, nao em um elemento de texto.
 * O ALESYS faz o mesmo em extrairDadosXmlNfce(): pega @Id e remove o prefixo.
 */
export function atributoTag(xml: string, tag: string, atributo: string): string | null {
    if (!xml) return null;
    const match = xml.match(
        new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*\\b${atributo}\\s*=\\s*["']([^"']+)["']`, 'i')
    );
    return match ? match[1].trim() : null;
}

function chaveDoXml(xml: string): string | null {
    const id = atributoTag(xml, 'infNFe', 'Id');
    if (!id) return null;
    return id.replace(/^NFe/i, '');
}

function valorEmpresa(empresa: any, nomes: string[]): string {
    const normalizados = new Set(nomes.map((nome) => nome.toLowerCase()));
    const chave = Object.keys(empresa ?? {}).find((key) => normalizados.has(key.toLowerCase()));
    return chave ? String(empresa[chave] ?? '') : '';
}

function texto(valor: unknown): string {
    return valor === null || valor === undefined ? '' : String(valor);
}

/**
 * @param nota resposta de GET /nfce/{id}/consulta (o objeto `nota`)
 * @param payload o corpo que enviamos a POST /nfce/criar
 * @param empresa linha de Empresa (emitente), pode vir null
 * @param ambiente '1' producao | '2' homologacao
 */
export function montarCupom(
    pedidoId: number,
    statusAlenfe: string,
    nota: any,
    payload: any,
    empresa: any,
    ambiente: string | null
): Cupom {
    const xml = String(nota?.xmlImpressao ?? '');
    const itensPayload = Array.isArray(payload?.itens) ? payload.itens : [];
    const pagamentosPayload = Array.isArray(payload?.pagamentos) ? payload.pagamentos : [];

    const total = Number(
        nota?.valorNota ??
        itensPayload.reduce((soma: number, item: any) => soma + Number(item.valorTotal ?? 0), 0)
    );

    return {
        pedidoId,
        status: statusAlenfe,
        nfceId: nota?.id ?? null,
        numero: nota?.numero ?? valorTag(xml, 'nNF') ?? null,
        serie: nota?.serie ?? valorTag(xml, 'serie') ?? null,
        // A consulta do ALENFE nao devolve `ambiente`; o XML ou a configuracao sim.
        ambiente: valorTag(xml, 'tpAmb') ?? ambiente ?? null,
        dataEmissao:
            nota?.dataAutorizacao ??
            nota?.dataEmissao ??
            nota?.dataContingencia ??
            valorTag(xml, 'dhEmi') ??
            null,
        chaveAcesso: texto(nota?.chaveAcesso || chaveDoXml(xml) || valorTag(xml, 'chNFe')),
        protocolo: texto(nota?.protocolo || valorTag(xml, 'nProt')),
        motivo: texto(nota?.motivoRejeicao ?? nota?.motivoContingencia ?? ''),
        xmlImpressao: xml,
        qrCode: valorTag(xml, 'qrCode'),
        urlChave: valorTag(xml, 'urlChave'),
        emitente: {
            razaoSocial: valorTag(xml, 'xNome') ?? valorEmpresa(empresa, ['RazaoSocial', 'Razao_Social']),
            nomeFantasia: valorTag(xml, 'xFant') ?? valorEmpresa(empresa, ['NomeFantasia', 'Nome_Fantasia']),
            cnpj: valorTag(xml, 'CNPJ') ?? valorEmpresa(empresa, ['Cnpj', 'CNPJ']),
            ie: valorTag(xml, 'IE') ?? valorEmpresa(empresa, ['InscricaoEstadual', 'IE']),
            logradouro: valorTag(xml, 'xLgr') ?? valorEmpresa(empresa, ['Logradouro', 'Endereco']),
            numero: valorTag(xml, 'nro') ?? valorEmpresa(empresa, ['Numero']),
            bairro: valorTag(xml, 'xBairro') ?? valorEmpresa(empresa, ['Bairro']),
            cidade: valorTag(xml, 'xMun') ?? valorEmpresa(empresa, ['Cidade']),
            uf: valorTag(xml, 'UF') ?? valorEmpresa(empresa, ['Uf', 'UF']),
            cep: valorTag(xml, 'CEP') ?? valorEmpresa(empresa, ['Cep', 'CEP']),
        },
        itens: itensPayload,
        pagamentos: pagamentosPayload.map((pagamento: any) => ({
            ...pagamento,
            descricao: rotuloFormaPagamento(String(pagamento.formaPagamento)),
        })),
        totais: {
            vProd: total,
            vDesc: Number(valorTag(xml, 'vDesc') ?? 0),
            vNF: total,
        },
        troco: Number(valorTag(xml, 'vTroco') ?? 0),
    };
}
