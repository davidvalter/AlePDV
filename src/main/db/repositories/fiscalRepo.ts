import { getPool, getConnection } from '../connection';
import { statusParaPedido } from '../../fiscal/alenfeStatus';

/**
 * Repositorio de VendasNFCE.
 *
 * Invariantes do schema do ALESYS (database/Alesys_Schema.sql):
 *  - `UNIQUE KEY uq_pedido (PedidoId)` -> uma linha por pedido. Toda gravacao
 *    e INSERT ... ON DUPLICATE KEY UPDATE, como faz o emitir_nfce.php.
 *  - `NfceId` guarda o id da nota no ALENFE.
 *  - `Protocolo` (varchar 20) guarda o protocolo da SEFAZ — nunca "ALENFE:{id}".
 *  - `DadosImpressao` e o cupom pronto em JSON; o PDV web do ALESYS le esse
 *    campo em status_nfce.php. Se nao gravar, o cupom abre vazio la.
 */

export type RegistroFiscal = {
  Id: number;
  PedidoId: number;
  NfceId: number | null;
  ChaveAcesso: string | null;
  Protocolo: string | null;
  Status: string;
  MotivoRejeicao: string | null;
  XmlProc: string | null;
  XmlContingencia: string | null;
  DadosImpressao: string | null;
  PayloadEnvio: string | null;
  Tentativas: number;
  CriadoEm: Date;
  AtualizadoEm: Date;
};

export const fiscalRepo = {
  /**
   * Garante a linha do pedido e devolve o Id dela, sem duplicar.
   * Contorna `uq_pedido`: o retry do mesmo pedido reaproveita a linha.
   */
  async criarRegistro(pedidoId: number, payloadEnvio: object): Promise<number> {
    await getPool().execute(
      `INSERT INTO VendasNFCE (PedidoId, Status, PayloadEnvio, Tentativas, CriadoEm, AtualizadoEm)
       VALUES (?, 'PENDENTE', ?, 0, NOW(), NOW())
       ON DUPLICATE KEY UPDATE
         PayloadEnvio = VALUES(PayloadEnvio),
         AtualizadoEm = NOW()`,
      [pedidoId, JSON.stringify(payloadEnvio)]
    );

    const registro = await fiscalRepo.getByPedido(pedidoId);
    if (!registro) {
      throw new Error(`Nao foi possivel registrar a emissao do pedido #${pedidoId}`);
    }
    return registro.Id;
  },

  /**
   * Marca a emissao como enviada ao ALENFE.
   * O id do ALENFE vai para `NfceId`; `Protocolo` fica intocado ate a SEFAZ responder.
   */
  async marcarEnviado(pedidoId: number, alenfeId: number): Promise<void> {
    await getPool().execute(
      `UPDATE VendasNFCE
       SET NfceId = ?, Status = 'ENVIADA', Tentativas = Tentativas + 1, AtualizadoEm = NOW()
       WHERE PedidoId = ?`,
      [alenfeId, pedidoId]
    );
  },

  /**
   * Grava o resultado de uma consulta. Chaveado por PedidoId porque a linha e
   * unica por pedido. Mantem o que ja estava gravado quando o campo vem vazio
   * (uma consulta em andamento nao pode apagar a chave de uma autorizada).
   */
  async atualizarStatus(pedidoId: number, dados: {
    status: string;
    chaveAcesso?: string | null;
    protocolo?: string | null;
    xmlProc?: string | null;
    xmlContingencia?: string | null;
    dadosImpressao?: object | null;
    motivoRejeicao?: string | null;
  }): Promise<void> {
    const conn = await getConnection();
    try {
      await conn.beginTransaction();

      await conn.execute(
        `UPDATE VendasNFCE
         SET Status = ?,
             ChaveAcesso = COALESCE(?, ChaveAcesso),
             Protocolo = COALESCE(?, Protocolo),
             XmlProc = COALESCE(?, XmlProc),
             XmlContingencia = COALESCE(?, XmlContingencia),
             DadosImpressao = COALESCE(?, DadosImpressao),
             MotivoRejeicao = ?,
             AtualizadoEm = NOW()
         WHERE PedidoId = ?`,
        [
          dados.status,
          dados.chaveAcesso ?? null,
          dados.protocolo ?? null,
          dados.xmlProc ?? null,
          dados.xmlContingencia ?? null,
          dados.dadosImpressao ? JSON.stringify(dados.dadosImpressao) : null,
          dados.motivoRejeicao ?? null,
          pedidoId,
        ]
      );

      const statusNFe = statusParaPedido(dados.status);
      await conn.execute(
        `UPDATE Pedidos
         SET StatusNFe = ?,
             ChaveNFe = COALESCE(?, ChaveNFe),
             ProtocoloNFe = COALESCE(?, ProtocoloNFe),
             DataEmissaoNFe = CASE WHEN ? = 1 THEN NOW() ELSE DataEmissaoNFe END
         WHERE Id = ?`,
        [
          statusNFe,
          dados.chaveAcesso ?? null,
          dados.protocolo ?? null,
          statusNFe === 'emitida' ? 1 : 0,
          pedidoId,
        ]
      );

      await conn.commit();
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
  },

  async getByPedido(pedidoId: number): Promise<RegistroFiscal | null> {
    const [rows] = await getPool().execute(
      `SELECT * FROM VendasNFCE WHERE PedidoId = ? LIMIT 1`,
      [pedidoId]
    );
    return ((rows as any[])[0] as RegistroFiscal) ?? null;
  },

  /**
   * Emissoes que ficaram sem resultado: o app fechou no meio, ou o ALENFE
   * demorou mais que a janela de polling. Usado na conciliacao do boot.
   */
  async getPendentes(): Promise<RegistroFiscal[]> {
    const [rows] = await getPool().execute(
      `SELECT * FROM VendasNFCE
       WHERE Status IN ('PENDENTE', 'ENVIADA')
         AND NfceId IS NOT NULL
         AND AtualizadoEm >= NOW() - INTERVAL 24 HOUR
       ORDER BY CriadoEm ASC`
    );
    return rows as RegistroFiscal[];
  },
};

export { statusParaPedido };
