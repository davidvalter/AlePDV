/**
 * Consulta ativa do resultado da NFC-e.
 *
 * O AlePDV é independente do ALESYS para emitir: ele fala direto com o ALENFE.
 * O webhook do ALENFE continua apontado para o ALESYS e não é usado aqui.
 * O resultado é descoberto consultando `GET /nfce/{id}/consulta`.
 *
 * Regras (docs/integracao-nfce.md §3):
 *  - `AUTORIZADA` e `PROCESSADO` são sucesso (o pipeline do ALENFE termina em
 *    `PROCESSADO`).
 *  - Intervalos crescentes, janela total configurável; ao esgotar, o estado
 *    local vira `indeterminate` e a tela é liberada para reconsulta manual —
 *    nunca fica presa em "aguardando".
 *  - Falha de rede não é resposta: registra e tenta de novo no próximo tick.
 */

import { enviarParaRenderer } from '../ipc/rendererBridge';
import { alenfeClient } from './alenfeClient';
import { fiscalRepo } from '../db/repositories/fiscalRepo';
import { empresaRepo } from '../db/repositories/empresaRepo';
import { logger } from '../utils/logger';
import { classificarStatus, statusVendasNfce } from './alenfeStatus';
import { montarCupom, Cupom } from './cupom';

/** Espera antes de cada tentativa seguinte, em ms. O último valor se repete. */
const ESPERAS_MS = [1500, 2000, 2000, 3000, 3000, 4000, 5000, 8000, 8000, 15000];
const JANELA_PADRAO_MS = 5 * 60 * 1000;

export type EstadoFiscal =
    | 'polling'
    | 'authorized'
    | 'contingency'
    | 'rejected'
    | 'indeterminate';

export type EventoFiscal = {
    pedidoId: number;
    estado: EstadoFiscal;
    statusAlenfe: string | null;
    motivo?: string | null;
    cupom?: Cupom | null;
};

type EmissaoAtiva = {
    pedidoId: number;
    nfceId: number;
    tentativa: number;
    encerrado: boolean;
    tickTimer: NodeJS.Timeout | null;
    janelaTimer: NodeJS.Timeout | null;
};

const ativos = new Map<number, EmissaoAtiva>();

function janelaMs(): number {
    // Sem mínimo artificial: permite encurtar em teste e em configuração.
    const configurado = Number(process.env.ALENFE_POLL_TIMEOUT_MS);
    return Number.isFinite(configurado) && configurado > 0 ? configurado : JANELA_PADRAO_MS;
}

function emitirEvento(evento: EventoFiscal): void {
    enviarParaRenderer('fiscal:status', evento);
}

/** Para de acompanhar o pedido: cancela os dois timers. */
function encerrar(pedidoId: number): void {
    const ativo = ativos.get(pedidoId);
    if (!ativo) return;
    ativo.encerrado = true;
    if (ativo.tickTimer) clearTimeout(ativo.tickTimer);
    if (ativo.janelaTimer) clearTimeout(ativo.janelaTimer);
    ativo.tickTimer = null;
    ativo.janelaTimer = null;
    ativos.delete(pedidoId);
}

/** Cancela todos os pollings (usado no shutdown). */
export function pararTodos(): void {
    for (const pedidoId of [...ativos.keys()]) encerrar(pedidoId);
}

/** Pedidos com acompanhamento em curso — usado em teste/diagnóstico. */
export function emAcompanhamento(): number[] {
    return [...ativos.keys()];
}

/**
 * Aplica um resultado de consulta no banco. Devolve o estado local.
 * Idempotente: pode ser chamado pelo poller e pela reconsulta manual.
 */
async function aplicarResultado(
    pedidoId: number,
    payloadEnvio: any,
    nota: any,
    ambiente: string | null
): Promise<{ estado: EstadoFiscal; cupom: Cupom | null; statusAlenfe: string; motivo: string | null }> {
    const statusAlenfe = String(nota?.status ?? '').toUpperCase();
    const desfecho = classificarStatus(statusAlenfe);
    const motivo = nota?.motivoRejeicao ?? nota?.motivoContingencia ?? null;

    const imprimivel = desfecho === 'autorizada' || desfecho === 'contingencia';
    const cupom = imprimivel
        ? montarCupom(
            pedidoId,
            statusAlenfe,
            nota,
            payloadEnvio,
            await empresaRepo.getDadosEmitente(),
            ambiente
        )
        : null;

    await fiscalRepo.atualizarStatus(pedidoId, {
        status: statusVendasNfce(statusAlenfe),
        chaveAcesso: nota?.chaveAcesso ?? null,
        protocolo: nota?.protocolo ?? null,
        xmlProc: nota?.xmlImpressao ?? null,
        xmlContingencia: desfecho === 'contingencia' ? nota?.xmlImpressao ?? null : null,
        dadosImpressao: cupom as any,
        motivoRejeicao: motivo,
    });

    switch (desfecho) {
        case 'autorizada':
            return { estado: 'authorized', cupom, statusAlenfe, motivo };
        case 'contingencia':
            return { estado: 'contingency', cupom, statusAlenfe, motivo };
        case 'nao_autorizada':
            return { estado: 'rejected', cupom: null, statusAlenfe, motivo };
        default:
            return { estado: 'polling', cupom: null, statusAlenfe, motivo };
    }
}

/** Consulta uma vez. Usado pelo poller e pela reconsulta manual (botão). */
export async function consultarUmaVez(pedidoId: number): Promise<EventoFiscal> {
    const registro = await fiscalRepo.getByPedido(pedidoId);
    if (!registro) {
        return {
            pedidoId,
            estado: 'rejected',
            statusAlenfe: null,
            motivo: 'Nenhuma emissão registrada para este pedido.',
        };
    }
    if (!registro.NfceId) {
        return {
            pedidoId,
            estado: 'indeterminate',
            statusAlenfe: registro.Status,
            motivo: 'A nota ainda não tem identificador no ALENFE.',
        };
    }

    const config = await empresaRepo.getAlenfeConfig();
    const resposta = await alenfeClient.consultarStatus(registro.NfceId);
    const nota = resposta?.nota ?? resposta?.data?.nota ?? resposta?.data ?? resposta;
    if (!nota || !nota.status) {
        throw new Error('Resposta da consulta sem status');
    }

    let payloadEnvio: any = null;
    if (registro.PayloadEnvio) {
        try {
            payloadEnvio = JSON.parse(registro.PayloadEnvio);
        } catch {
            payloadEnvio = null;
        }
    }

    const resultado = await aplicarResultado(pedidoId, payloadEnvio, nota, config.ambiente);
    logger.info('fiscal.consulta.resultado', {
        pedidoId,
        nfceId: registro.NfceId,
        statusAlenfe: resultado.statusAlenfe,
        estado: resultado.estado,
    });

    return {
        pedidoId,
        estado: resultado.estado,
        statusAlenfe: resultado.statusAlenfe,
        motivo: resultado.motivo,
        cupom: resultado.cupom,
    };
}

function agendarProxima(pedidoId: number, tentativa: number): void {
    const ativo = ativos.get(pedidoId);
    if (!ativo || ativo.encerrado) return;

    const espera = ESPERAS_MS[Math.min(tentativa - 1, ESPERAS_MS.length - 1)];
    ativo.tentativa = tentativa;
    ativo.tickTimer = setTimeout(() => void executarTick(pedidoId, tentativa), espera);
}

async function executarTick(pedidoId: number, tentativa: number): Promise<void> {
    const ativo = ativos.get(pedidoId);
    if (!ativo || ativo.encerrado) return;

    try {
        const resultado = await consultarUmaVez(pedidoId);
        if (resultado.estado !== 'polling') {
            encerrar(pedidoId);
            emitirEvento(resultado);
            return;
        }
    } catch (error: any) {
        // Falha de rede/5xx não é resultado: só registra e tenta de novo.
        if (tentativa === 1 || tentativa % 5 === 0) {
            logger.warn('fiscal.consulta.falhou', {
                pedidoId,
                nfceId: ativo.nfceId,
                tentativa,
                erro: error?.message,
            });
        }
    }

    agendarProxima(pedidoId, tentativa + 1);
}

/**
 * Começa a acompanhar uma emissão. Se já houver polling para o pedido, ignora
 * (não duplica timer).
 */
export function iniciarAcompanhamento(pedidoId: number, nfceId: number): void {
    if (ativos.has(pedidoId)) return;

    const ativo: EmissaoAtiva = {
        pedidoId,
        nfceId,
        tentativa: 0,
        encerrado: false,
        tickTimer: null,
        janelaTimer: null,
    };
    ativos.set(pedidoId, ativo);

    ativo.janelaTimer = setTimeout(() => {
        const atual = ativos.get(pedidoId);
        if (!atual || atual.encerrado) return;
        logger.warn('fiscal.consulta.janela_esgotada', {
            pedidoId,
            nfceId,
            janelaMs: janelaMs(),
        });
        encerrar(pedidoId);
        emitirEvento({
            pedidoId,
            estado: 'indeterminate',
            statusAlenfe: null,
            motivo: 'A SEFAZ ainda não respondeu. Use "Consultar situação" para tentar de novo.',
        });
    }, janelaMs());

    // Primeira consulta logo (a nota já teve tempo de ser enfileirada).
    agendarProxima(pedidoId, 1);
}

/** Reconsulta manual: reinicia a janela de acompanhamento para o pedido. */
export async function reconsultar(pedidoId: number): Promise<EventoFiscal> {
    encerrar(pedidoId);
    const resultado = await consultarUmaVez(pedidoId);
    if (resultado.estado === 'polling') {
        const registro = await fiscalRepo.getByPedido(pedidoId);
        if (registro?.NfceId) {
            iniciarAcompanhamento(pedidoId, registro.NfceId);
            // O acompanhamento já vai consultar; devolve o estado atual sem esperar.
            return { ...resultado, estado: 'polling' };
        }
    }
    emitirEvento(resultado);
    return resultado;
}

/**
 * Conciliação do boot: retoma o acompanhamento das emissões que ficaram sem
 * resultado (app fechado no meio, ou janela esgotada).
 */
export async function conciliarPendentes(): Promise<number> {
    try {
        const pendentes = await fiscalRepo.getPendentes();
        let retomadas = 0;

        for (const registro of pendentes) {
            if (!registro.NfceId) continue;
            const nfceId = registro.NfceId;
            retomadas += 1;
            logger.info('fiscal.conciliacao.retomando', {
                pedidoId: registro.PedidoId,
                nfceId,
                status: registro.Status,
            });

            void consultarUmaVez(registro.PedidoId)
                .then((resultado) => {
                    if (resultado.estado === 'polling') {
                        iniciarAcompanhamento(registro.PedidoId, nfceId);
                    } else {
                        emitirEvento(resultado);
                    }
                })
                .catch((error: any) => {
                    logger.warn('fiscal.conciliacao.falhou', {
                        pedidoId: registro.PedidoId,
                        erro: error?.message,
                    });
                    iniciarAcompanhamento(registro.PedidoId, nfceId);
                });
        }

        return retomadas;
    } catch (error: any) {
        logger.error('fiscal.conciliacao.erro', error);
        return 0;
    }
}
