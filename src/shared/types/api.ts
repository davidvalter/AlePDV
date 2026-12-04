export interface ApiResult<T = undefined> {
    success: boolean;
    data?: T;
    error?: string;
}

/** Estado local da emissao fiscal (espelha o que a tela usa). */
export type FiscalStatusLocal =
    | 'idle'
    | 'processing'
    | 'polling'
    | 'authorized'
    | 'contingency'
    | 'rejected'
    | 'indeterminate';

export interface ResultadoEmissao {
    success: boolean;
    alenfeId?: number;
    /** true quando nao houve envio novo: o acompanhamento foi retomado. */
    retomado?: boolean;
    estado?: 'polling' | 'authorized' | 'contingency';
    error?: string;
}

export interface EventoFiscal {
    pedidoId: number;
    estado: FiscalStatusLocal;
    statusAlenfe: string | null;
    motivo?: string | null;
    cupom?: any | null;
}

export interface PdvApi {
    // Configuracao
    checkConfig: () => Promise<boolean>;
    saveConfig: (config: any) => Promise<boolean>;
    testConnection: () => Promise<boolean>;
    openLogFile: () => Promise<{ success: boolean; path: string; error?: string }>;

    // Autenticacao
    login: (username: string, senha: string) => Promise<{ success: boolean; user?: any; error?: string }>;

    // Cardapio
    getProducts: () => Promise<ApiResult<any[]>>;
    getCategories: () => Promise<ApiResult<string[]>>;

    // Pedidos
    createOrder: (data: any) => Promise<ApiResult<number>>;
    addItem: (data: any) => Promise<ApiResult<number>>;
    removeItem: (itemId: number, pedidoId: number) => Promise<ApiResult>;
    getOrderItens: (pedidoId: number) => Promise<ApiResult<any[]>>;
    closeOrder: (pedidoId: number, formaPagamento: string) => Promise<ApiResult>;
    getOpenOrders: () => Promise<ApiResult<any[]>>;

    // Fiscal
    getFiscalEnvironment: () => Promise<{ success: boolean; ambiente?: string | null; cpfPadraoConfigurado?: boolean; error?: string }>;
    emitDocument: (pedidoId: number, documento?: string) => Promise<ResultadoEmissao>;
    reconsultarNota: (pedidoId: number) => Promise<EventoFiscal & { success: boolean; error?: string }>;
    cancelarNota: (pedidoId: number, justificativa: string) => Promise<{ success: boolean; error?: string }>;
    onFiscalStatus: (callback: (data: EventoFiscal) => void) => () => void;

    // Impressao
    printCupom: (pedidoId: number) => Promise<{ success: boolean; error?: string }>;

    // Caixa
    openCash: (responsavelId: number) => Promise<ApiResult<number>>;
    getOpenCash: () => Promise<ApiResult<any>>;

    // Empresa
    getEmpresa: () => Promise<ApiResult<any>>;
}
