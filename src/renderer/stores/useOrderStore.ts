import { create } from 'zustand';
import type { FiscalStatusLocal } from '@shared/types/api';

interface OrderState {
  currentPedidoId: number | null;
  cart: any[];
  total: number;
  tipo: 'mesa' | 'balcao' | 'delivery';
  mesa: string | null;
  fiscalStatus: FiscalStatusLocal;
  paymentRecorded: boolean;
  customerDocument: string | null;
  finalizeError: string | null;
  /** Cupom pronto (DANFE simplificado) devolvido pela consulta ao ALENFE. */
  receipt: any | null;
  applyFiscalEvent: (evento: {
    estado: FiscalStatusLocal;
    motivo?: string | null;
    cupom?: any | null;
  }) => void;
  setTipo: (tipo: 'mesa' | 'balcao' | 'delivery') => void;
  setMesa: (mesa: string | null) => void;
  createOrder: (responsavelId: number) => Promise<void>;
  addToCart: (product: any) => Promise<void>;
  removeFromCart: (itemId: number) => Promise<void>;
  loadCart: () => Promise<void>;
  finalizar: (formaPagamento: string, clienteDocumento?: string) => Promise<{
    success: boolean;
    alenfeId?: number;
    retomado?: boolean;
    message?: string;
    error?: string;
  }>;
  reconsultar: () => Promise<{ success: boolean; error?: string }>;
  setReceipt: (receipt: any | null) => void;
  clear: () => void;
}

export const useOrderStore = create<OrderState>((set, get) => ({
  currentPedidoId: null,
  cart: [],
  total: 0,
  tipo: 'balcao',
  mesa: null,
  fiscalStatus: 'idle',
  paymentRecorded: false,
  customerDocument: null,
  finalizeError: null,
  receipt: null,

  applyFiscalEvent: ({ estado, motivo, cupom }) => set({
    fiscalStatus: estado,
    receipt: cupom ?? get().receipt,
    finalizeError: estado === 'rejected'
      ? (motivo || 'A emissão fiscal não foi autorizada. Consulte o log para detalhes.')
      : estado === 'indeterminate'
        ? (motivo || 'A SEFAZ ainda não respondeu. Use "Consultar situação".')
        : null,
  }),

  setTipo: (tipo) => set({ tipo }),
  setMesa: (mesa) => set({ mesa }),

  createOrder: async (responsavelId) => {
    const { tipo, mesa } = get();
    const result = await window.pdv.createOrder({ tipo, mesa, responsavelId, cliente: null });
    if (result.success && result.data) {
      set({
        currentPedidoId: result.data,
        paymentRecorded: false,
        fiscalStatus: 'idle',
        receipt: null,
        finalizeError: null,
      });
    } else {
      set({ finalizeError: result.error || 'Não foi possível abrir o pedido.' });
    }
  },

  addToCart: async (product) => {
    const { currentPedidoId, cart, paymentRecorded } = get();
    if (!currentPedidoId || paymentRecorded) return;
    const result = await window.pdv.addItem({
      pedidoId: currentPedidoId,
      cardapioId: product.Id,
      quantidade: 1,
      valorUnitario: product.PrecoVenda,
    });
    if (result.success && result.data) {
      set({
        cart: [...cart, { ...product, itemId: result.data, quantity: 1 }],
        total: cart.reduce((acc, i) => acc + Number(i.PrecoVenda), 0) + Number(product.PrecoVenda),
      });
    }
  },

  removeFromCart: async (itemId) => {
    const { currentPedidoId, cart, paymentRecorded } = get();
    if (!currentPedidoId || paymentRecorded) return;
    await window.pdv.removeItem(itemId, currentPedidoId);
    const newCart = cart.filter((i) => i.itemId !== itemId);
    set({
      cart: newCart,
      total: newCart.reduce((acc, i) => acc + Number(i.PrecoVenda), 0),
    });
  },

  loadCart: async () => {
    const { currentPedidoId } = get();
    if (!currentPedidoId) return;
    const result = await window.pdv.getOrderItens(currentPedidoId);
    if (result.success && result.data) {
      set({
        cart: result.data,
        total: result.data.reduce((acc: number, i: any) => acc + Number(i.ValorTotal ?? 0), 0),
      });
    }
  },

  finalizar: async (formaPagamento, clienteDocumento) => {
    const { currentPedidoId } = get();
    if (!currentPedidoId) {
      return { success: false, error: 'Não há um pedido ativo para finalizar.' };
    }

    const documento = clienteDocumento ?? get().customerDocument ?? undefined;
    set({ fiscalStatus: 'processing', finalizeError: null, customerDocument: documento || null });
    let paymentRecorded = get().paymentRecorded;

    try {
      if (!paymentRecorded) {
        const paymentResult = await window.pdv.closeOrder(currentPedidoId, formaPagamento);
        if (!paymentResult.success) {
          throw new Error(paymentResult.error || 'Não foi possível registrar o pagamento.');
        }
        paymentRecorded = true;
        set({ paymentRecorded: true });
      }

      const fiscalResult = await window.pdv.emitDocument(currentPedidoId, documento);
      if (!fiscalResult.success) {
        const fiscalError = fiscalResult.error || 'O serviço fiscal não aceitou a solicitação.';
        const errorMessage = `Pagamento registrado, mas a emissão da NFC-e falhou: ${fiscalError}`;
        set({ fiscalStatus: 'rejected', finalizeError: errorMessage });
        return { success: false, error: errorMessage };
      }

      // Se já estava autorizada/contingência, o serviço devolve o estado real.
      const estado = fiscalResult.estado ?? 'polling';
      set({
        fiscalStatus: estado === 'authorized' ? 'authorized'
          : estado === 'contingency' ? 'contingency'
            : 'polling',
        finalizeError: null,
      });

      return {
        success: true,
        alenfeId: fiscalResult.alenfeId,
        retomado: fiscalResult.retomado,
        message: fiscalResult.retomado
          ? 'Esta nota já havia sido enviada. Retomando o acompanhamento.'
          : 'Pagamento registrado e solicitação da NFC-e enviada. Aguardando retorno do ALENFE.',
      };
    } catch (error: any) {
      const message = error?.message || 'Erro inesperado ao finalizar o pedido.';
      const errorMessage = paymentRecorded
        ? `Pagamento registrado, mas ocorreu uma falha na emissão fiscal: ${message}`
        : `Não foi possível registrar o pagamento: ${message}`;
      set({ fiscalStatus: 'rejected', finalizeError: errorMessage });
      return { success: false, error: errorMessage };
    }
  },

  /** Botão "Consultar situação" — reconsulta a nota no ALENFE. */
  reconsultar: async () => {
    const { currentPedidoId } = get();
    if (!currentPedidoId) {
      return { success: false, error: 'Não há um pedido ativo para consultar.' };
    }
    set({ fiscalStatus: 'polling', finalizeError: null });
    try {
      const resultado = await window.pdv.reconsultarNota(currentPedidoId);
      if (!resultado.success) {
        set({ fiscalStatus: 'indeterminate', finalizeError: resultado.error ?? null });
        return { success: false, error: resultado.error };
      }
      get().applyFiscalEvent({
        estado: resultado.estado,
        motivo: resultado.motivo ?? null,
        cupom: resultado.cupom ?? null,
      });
      return { success: true };
    } catch (error: any) {
      const message = error?.message || 'Falha ao consultar a situação da nota.';
      set({ fiscalStatus: 'indeterminate', finalizeError: message });
      return { success: false, error: message };
    }
  },

  setReceipt: (receipt) => set({ receipt }),

  clear: () =>
    set({
      currentPedidoId: null,
      cart: [],
      total: 0,
      fiscalStatus: 'idle',
      paymentRecorded: false,
      customerDocument: null,
      finalizeError: null,
      receipt: null,
      mesa: null,
    }),
}));
