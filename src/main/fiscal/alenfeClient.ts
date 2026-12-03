/**
 * Cliente HTTP do ALENFE.
 *
 * O AlePDV fala direto com o gateway — nao passa pelo ALESYS e nao recebe
 * webhook. O resultado e obtido por `consultarStatus` (ver fiscalPoller.ts).
 */

import axios from 'axios';
import { empresaRepo, AlenfeConfig } from '../db/repositories/empresaRepo';

async function config(): Promise<AlenfeConfig> {
    return empresaRepo.getAlenfeConfig();
}

/** Mensagem legivel de um erro HTTP do ALENFE. */
function detalharErro(status: number, body: any): string {
    const detalhe =
        body?.error ||
        body?.message ||
        (Array.isArray(body?.errors)
            ? body.errors
                .map((item: any) => {
                    const caminho = item?.path || item?.instancePath || item?.schemaPath;
                    const mensagem = item?.message || String(item);
                    return caminho ? `${caminho}: ${mensagem}` : mensagem;
                })
                .join('; ')
            : '') ||
        'Resposta sem detalhes do servidor.';
    return `ALENFE respondeu HTTP ${status}: ${detalhe}`;
}

export const alenfeClient = {
    /** POST /nfce/criar — devolve o id da nota no ALENFE. */
    async enviarDocumento(payload: any): Promise<{ id: number }> {
        const cfg = await config();
        try {
            const response = await axios.post(`${cfg.url}/nfce/criar`, payload, {
                timeout: 15000,
                headers: {
                    'x-api-key': cfg.apiKey,
                    'Content-Type': 'application/json',
                },
            });
            const id = Number(response.data?.id ?? response.data?.data?.id);
            return { id };
        } catch (error: any) {
            const status = error?.response?.status;
            if (status) {
                throw new Error(detalharErro(status, error.response.data), { cause: error });
            }
            throw error;
        }
    },

    /** GET /nfce/:id/consulta — estado atual da nota no ALENFE. */
    async consultarStatus(nfceId: number): Promise<any> {
        const cfg = await config();
        const { data } = await axios.get(`${cfg.url}/nfce/${nfceId}/consulta`, {
            timeout: 10000,
            headers: { 'x-api-key': cfg.apiKey },
        });
        return data;
    },

    /**
     * POST /nfce/:id/cancelar — cancela uma NFC-e autorizada.
     * Justificativa entre 15 e 255 caracteres (exigencia da SEFAZ).
     */
    async cancelar(nfceId: number, justificativa: string): Promise<any> {
        const xJust = String(justificativa ?? '').trim();
        if (xJust.length < 15) {
            throw new Error('A justificativa do cancelamento precisa de pelo menos 15 caracteres.');
        }
        if (xJust.length > 255) {
            throw new Error('A justificativa do cancelamento deve ter no maximo 255 caracteres.');
        }

        const cfg = await config();
        try {
            const { data } = await axios.post(
                `${cfg.url}/nfce/${nfceId}/cancelar`,
                { xJust },
                {
                    timeout: 20000,
                    headers: { 'x-api-key': cfg.apiKey, 'Content-Type': 'application/json' },
                }
            );
            return data;
        } catch (error: any) {
            const status = error?.response?.status;
            if (status) {
                throw new Error(detalharErro(status, error.response.data), { cause: error });
            }
            throw error;
        }
    },
};
