import { pedidoRepo } from '../db/repositories/pedidoRepo';
import { fiscalRepo } from '../db/repositories/fiscalRepo';
import { empresaRepo } from '../db/repositories/empresaRepo';
import { pagamentoRepo } from '../db/repositories/pagamentoRepo';
import { alenfeClient } from './alenfeClient';
import { logger } from '../utils/logger';
import { codigoFormaPagamento } from './formaPagamento';
import { iniciarAcompanhamento } from './fiscalPoller';
import { classificarStatus } from './alenfeStatus';

const documentoValido = (documento: string) => /^\d{11}$|^\d{14}$/.test(documento);

export type ResultadoEmissao = {
    success: boolean;
    alenfeId?: number;
    /** true quando nao houve envio novo: o polling foi apenas retomado. */
    retomado?: boolean;
    /** Estado inicial do acompanhamento, para a tela. */
    estado?: 'polling' | 'authorized' | 'contingency';
    error?: string;
};

export const fiscalService = {
    /**
     * Emite a NFC-e do pedido.
     *
     * Idempotencia (docs/integracao-nfce.md §3.3): a VendasNFCE tem uma linha
     * por pedido (`uq_pedido`). Se ja existe emissao em andamento ou autorizada,
     * NAO reenviamos — reenviar criaria outra nota no ALENFE, com outro id e
     * outro numero. So reenviamos o que foi rejeitado/erro.
     */
    async emitir(pedidoId: number, documentoCliente?: string): Promise<ResultadoEmissao> {
        logger.info('fiscal.emit.started', { pedidoId });

        try {
            const pedido = await pedidoRepo.getById(pedidoId);
            if (!pedido) throw new Error('Pedido nao encontrado');

            // -- 1. Ja existe emissao para este pedido? --
            const existente = await fiscalRepo.getByPedido(pedidoId);
            if (existente) {
                const desfecho = classificarStatus(existente.Status);
                const emAndamento =
                    existente.Status === 'PENDENTE' || existente.Status === 'ENVIADA';

                if (existente.NfceId && (emAndamento || desfecho === 'autorizada' || desfecho === 'contingencia')) {
                    logger.info('fiscal.emit.retomando', {
                        pedidoId,
                        nfceId: existente.NfceId,
                        status: existente.Status,
                    });
                    iniciarAcompanhamento(pedidoId, existente.NfceId);
                    return {
                        success: true,
                        alenfeId: existente.NfceId,
                        retomado: true,
                        estado: desfecho === 'autorizada'
                            ? 'authorized'
                            : desfecho === 'contingencia'
                                ? 'contingency'
                                : 'polling',
                    };
                }
                // REJEITADA / ERRO / CANCELADA caem adiante: pode tentar de novo.
            }

            // -- 2. Configuracao fiscal --
            const config = await empresaRepo.getAlenfeConfig();
            const ambiente = Number(config.ambiente);
            if (ambiente !== 1 && ambiente !== 2) {
                throw new Error('ALENFE_AMBIENTE ausente ou invalido. Use 1 para Producao ou 2 para Homologacao.');
            }

            // Documento: informado agora > o que ficou gravado no pedido > padrao.
            const informado = String(documentoCliente ?? '').replace(/\D/g, '');
            const gravado = String(pedido.Cliente ?? '').replace(/\D/g, '');
            if (ambiente === 2 && !documentoValido(informado || gravado)) {
                throw new Error('Em Homologacao, informe um CPF (11 digitos) ou CNPJ (14 digitos) antes de finalizar.');
            }
            const candidato = informado || gravado;
            if (candidato && !documentoValido(candidato)) {
                throw new Error('O CPF/CNPJ informado deve ter 11 ou 14 digitos.');
            }
            const documentoFiscal = candidato || config.cpfPadrao;
            if (!documentoValido(documentoFiscal)) {
                throw new Error('Informe um CPF/CNPJ valido do cliente ou configure ALENFE_CPF_PADRAO nas Configuracoes do ALESYS.');
            }

            // Persiste o documento no pedido: o retry precisa dele.
            if (candidato && candidato !== gravado) {
                await pedidoRepo.salvarDocumentoCliente(pedidoId, candidato);
            }

            // -- 3. Itens --
            const itens = await pedidoRepo.getItens(pedidoId);
            if (itens.length === 0) {
                throw new Error('O pedido nao possui itens validos para emissao');
            }

            const itensNfce = itens.map((item: any, index: number) => {
                const nome = String(item.CardapioNome ?? item.CardapioId ?? '');
                const ncm = String(item.NCM ?? '').replace(/\D/g, '');
                const cfop = String(item.CFOP ?? '').replace(/\D/g, '');

                // Igual ao emitir_nfce.php: nao emitir com dado fiscal inventado.
                if (!/^\d{8}$/.test(ncm)) {
                    throw new Error(`O item "${nome}" esta sem NCM valido. Corrija o cadastro fiscal antes de emitir.`);
                }
                if (!/^\d{4}$/.test(cfop)) {
                    throw new Error(`O item "${nome}" esta sem CFOP valido. Corrija o cadastro fiscal antes de emitir.`);
                }

                const quantidade = Number(item.Quantidade);
                const valorUnitario = Number(item.ValorUnitario);
                const valorTotal = Number((quantidade * valorUnitario).toFixed(2));
                const cest = String(item.CEST ?? '').replace(/\D/g, '');
                const csosn = String(item.CSOSN ?? '').replace(/\D/g, '');

                return {
                    codigo: String(item.CardapioId ?? ''),
                    descricao: ambiente === 2 && index === 0
                        ? config.descricaoHomologacao
                        : nome,
                    ncm,
                    cfop,
                    unidade: String(item.UnidadeMedida || 'UN'),
                    quantidade,
                    valorUnitario,
                    valorTotal,
                    ...(cest && /^\d{7}$/.test(cest) ? { cest } : {}),
                    ...(csosn && /^\d{3}$/.test(csosn) ? { csosn } : {}),
                };
            });

            // -- 4. Pagamentos --
            const pagamentos = await pagamentoRepo.getByPedido(pedidoId);
            if (pagamentos.length === 0) {
                throw new Error('Nenhum pagamento confirmado foi encontrado para este pedido');
            }
            const pagamentosNfce = pagamentos.map((pagamento: any) => ({
                formaPagamento: codigoFormaPagamento(pagamento.FormaPagamento),
                valor: Number(pagamento.Valor),
            }));

            // -- 5. Payload --
            const payload = {
                cliente: {
                    cpfCnpj: documentoFiscal,
                    nome: ambiente === 2 ? config.nomeHomologacao : config.consumidorPadrao,
                    endereco: config.endereco,
                },
                itens: itensNfce,
                pagamentos: pagamentosNfce,
            };

            // -- 6. Grava e envia --
            const vendaId = await fiscalRepo.criarRegistro(pedidoId, payload);
            logger.info('fiscal.emit.requesting_alenfe', {
                pedidoId,
                vendaId,
                ambiente,
                itemCount: itensNfce.length,
                reemissao: Boolean(existente),
            });

            const resposta = await alenfeClient.enviarDocumento(payload);
            if (!Number.isSafeInteger(resposta.id) || resposta.id <= 0) {
                throw new Error('O ALENFE nao retornou um identificador valido para a NFC-e');
            }

            await fiscalRepo.marcarEnviado(pedidoId, resposta.id);
            iniciarAcompanhamento(pedidoId, resposta.id);

            logger.info('fiscal.emit.sent', {
                pedidoId,
                vendaId,
                alenfeId: resposta.id,
                ambiente,
            });

            return { success: true, alenfeId: resposta.id, estado: 'polling' };
        } catch (error: any) {
            logger.error('fiscal.emit.failed', error, { pedidoId });
            return {
                success: false,
                error: error?.message ?? 'Erro desconhecido durante a emissao fiscal',
            };
        }
    },
};
