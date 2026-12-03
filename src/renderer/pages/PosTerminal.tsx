import { useEffect } from 'react';
import { useProductStore } from '../stores/useProductStore';
import { useOrderStore } from '../stores/useOrderStore';
import { useAuthStore } from '../stores/useAuthStore';
import { ProductCard } from '../components/ProductCard';
import { Cart } from '../components/Cart';
import { CategoryBar } from '../components/CategoryBar';
import { NfceReceiptModal } from '../components/NfceReceiptModal';

export function PosTerminal() {
  const { products, categories, selectedCategory, loadProducts, selectCategory, filtered } =
    useProductStore();
  const {
    createOrder,
    currentPedidoId,
    addToCart,
    clear,
    applyFiscalEvent,
    paymentRecorded,
    receipt,
    setReceipt,
  } = useOrderStore();
  const { user } = useAuthStore();

  useEffect(() => {
    loadProducts();
    if (!currentPedidoId && user) {
      createOrder(user.Id);
    }
  }, []);

  // Resultado da consulta ativa ao ALENFE (substitui o webhook).
  useEffect(() => {
    const unsubscribe = window.pdv.onFiscalStatus((data) => {
      if (!data || (data.pedidoId && data.pedidoId !== currentPedidoId)) return;

      applyFiscalEvent({
        estado: data.estado,
        motivo: data.motivo ?? null,
        cupom: data.cupom ?? null,
      });

      if (data.cupom) {
        setReceipt(data.cupom);
      }
    });
    return unsubscribe;
  }, [currentPedidoId, applyFiscalEvent, setReceipt]);

  const handleAddToCart = async (product: any) => {
    await addToCart(product);
  };

  const handleCloseReceipt = async () => {
    setReceipt(null);
    clear();
    if (user) await createOrder(user.Id);
  };

  return (
    <div className="flex h-full">
      <div className="flex-1 flex flex-col p-4 overflow-hidden">
        <CategoryBar
          categories={categories}
          selected={selectedCategory}
          onSelect={selectCategory}
        />
        <div className="flex-1 overflow-y-auto mt-4">
          {products.length === 0 ? (
            <div className="flex items-center justify-center h-full text-charcoal-700">
              Carregando produtos...
            </div>
          ) : (
            <div className="grid grid-cols-3 lg:grid-cols-4 gap-4">
              {filtered().map((product) => (
                <ProductCard
                  key={product.Id}
                  product={product}
                  onAdd={handleAddToCart}
                  disabled={paymentRecorded}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <Cart />

      {receipt && <NfceReceiptModal receipt={receipt} onClose={handleCloseReceipt} />}
    </div>
  );
}
