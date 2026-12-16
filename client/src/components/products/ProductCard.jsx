import React, { useState, useEffect, useMemo } from 'react';
import { Plus, Minus, ShoppingBag, AlertTriangle, Check } from 'lucide-react';
import { formatCurrency } from '../../utils/pricing.js';
import { getEffectivePurchaseOptions, getRemainingAddablePacks } from '../../utils/cart.js';
import { resolveAssetUrl } from '../../services/api.js';
import { useCart } from '../../context/CartContext.jsx';

export const ProductCard = ({ product }) => {
  const { cart, addToCart, loading } = useCart();

  const packOptions = useMemo(() => getEffectivePurchaseOptions(product), [product]);
  const isAvailable =
    product.isActive !== false &&
    product.stockQuantity > 0 &&
    product.isStockAvailable !== false &&
    packOptions.length > 0;

  const [selectedPackId, setSelectedPackId] = useState(() =>
    packOptions[0] ? packOptions[0].packSizeId : ''
  );
  const [packs, setPacks] = useState(1);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageError, setImageError] = useState(false);

  // Keep selected option synchronized when product or its options update
  useEffect(() => {
    const firstId = packOptions[0] ? packOptions[0].packSizeId : '';
    setSelectedPackId((prev) =>
      packOptions.some((opt) => opt.packSizeId === prev) ? prev : firstId
    );
    setPacks(1);
    setImageError(false);
  }, [product._id, packOptions]);

  const selectedOption =
    packOptions.find((opt) => opt.packSizeId === selectedPackId) || packOptions[0] || null;

  const productCartItems = (cart?.items || []).filter(
    (item) => String(item?.productId || item?.product?._id) === String(product?._id)
  );

  const selectedPackStock = selectedOption ? Number(selectedOption.availableStock ?? 0) : 0;
  const remainingAddable = selectedOption
    ? getRemainingAddablePacks(product, selectedOption, cart?.items || [])
    : 0;
  const canAddSelected = isAvailable && selectedPackStock > 0 && remainingAddable > 0;

  useEffect(() => {
    setPacks((prev) => {
      if (remainingAddable <= 0) return 1;
      return prev > remainingAddable ? remainingAddable : prev < 1 ? 1 : prev;
    });
  }, [selectedPackId, remainingAddable]);

  const handleIncrementPacks = () => {
    if (!canAddSelected) return;
    setPacks((prev) => (prev < remainingAddable ? prev + 1 : prev));
  };

  const handleDecrementPacks = () => {
    setPacks((prev) => (prev > 1 ? prev - 1 : 1));
  };

  const handleAddToCart = async () => {
    if (!canAddSelected || !selectedOption) return;
    const added = await addToCart(product, selectedOption, packs);
    if (added) {
      setPacks(1);
    }
  };

  const currentPrice = selectedOption ? selectedOption.price : Number(product.price) || 0;
  const currentSubtotal = Math.round(currentPrice * packs * 100) / 100;

  const fallbackImage =
    'https://images.unsplash.com/photo-1589301760014-d929f3979dbc?auto=format&fit=crop&w=800&q=80';
  const displayImage =
    imageError || !product.imageUrl ? fallbackImage : resolveAssetUrl(product.imageUrl);

  return (
    <div className="bg-white rounded-3xl border border-cream-200 overflow-hidden shadow-xs hover:shadow-md transition-all duration-300 flex flex-col justify-between group">
      {/* Product Image Container */}
      <div className="relative aspect-[4/3] w-full bg-cream-100 overflow-hidden">
        <img
          src={displayImage}
          alt={product.name}
          onLoad={() => setImageLoaded(true)}
          onError={() => setImageError(true)}
          className={`w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ${
            imageLoaded ? 'opacity-100' : 'opacity-0'
          }`}
          loading="lazy"
        />

        {/* Stock & In-Cart Badges */}
        <div className="absolute top-3 left-3 flex flex-wrap gap-1.5">
          {isAvailable ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-700/90 text-white backdrop-blur-md shadow-xs">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse"></span>
              In Stock
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-red-600/95 text-white backdrop-blur-md shadow-xs">
              <AlertTriangle className="w-3 h-3" />
              Out of Stock
            </span>
          )}

          {productCartItems.map((ci) => (
            <span
              key={ci.cartItemKey}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-400/95 text-stone-950 backdrop-blur-md shadow-xs"
            >
              <Check className="w-3 h-3" />
              {ci.numberOfPacks ?? ci.packs} × {ci.packSize || ci.packLabel}
            </span>
          ))}
        </div>

        {/* Unit Tag */}
        <div className="absolute top-3 right-3">
          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-white/90 text-gray-800 backdrop-blur-md uppercase tracking-wider shadow-xs">
            {product.measurementUnit}
          </span>
        </div>
      </div>

      {/* Product Details */}
      <div className="p-5 flex-1 flex flex-col justify-between">
        <div>
          <h3 className="font-display font-bold text-gray-900 text-lg leading-snug group-hover:text-mango-700 transition-colors">
            {product.name}
          </h3>

          {product.description && (
            <p className="text-xs text-gray-500 mt-1.5 line-clamp-2 leading-relaxed">
              {product.description}
            </p>
          )}
        </div>

        <div className="mt-4 pt-3 border-t border-cream-100 space-y-3">
          {/* Selected Pack Price Display */}
          <div className="flex items-baseline justify-between">
            <div>
              <span className="text-2xl font-black text-gray-900 tracking-tight">
                {formatCurrency(currentPrice)}
              </span>
              {selectedOption && (
                <span className="text-xs text-gray-500 font-semibold ml-1.5">
                  / {selectedOption.label}
                </span>
              )}
            </div>

            {selectedOption && (
              <span
                data-testid="selected-pack-stock"
                className={`text-[11px] font-bold ${
                  !isAvailable || selectedPackStock <= 0
                    ? 'text-red-600'
                    : remainingAddable <= 0
                    ? 'text-amber-700'
                    : 'text-emerald-700'
                }`}
              >
                {!isAvailable || selectedPackStock <= 0
                  ? 'Out of Stock'
                  : `Available: ${selectedPackStock} ${selectedPackStock === 1 ? 'pack' : 'packs'}${
                      remainingAddable < selectedPackStock
                        ? ` (${remainingAddable} left)`
                        : ''
                    }`}
              </span>
            )}
          </div>

          {isAvailable ? (
            <div className="space-y-3">
              {/* Predefined Pack Size Selector (NO manual input) */}
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-gray-600 mb-1.5">
                  Select Pack Size:
                </div>
                <div
                  className="grid grid-cols-2 gap-1.5"
                  role="radiogroup"
                  aria-label={`Select Pack Size for ${product.name}`}
                >
                  {packOptions.map((opt) => {
                    const isSelected = selectedOption && selectedOption.packSizeId === opt.packSizeId;
                    const optOutOfStock = Number(opt.availableStock ?? 0) <= 0;
                    return (
                      <button
                        key={opt.packSizeId}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => {
                          setSelectedPackId(opt.packSizeId);
                          setPacks(1);
                        }}
                        className={`px-2.5 py-2 rounded-xl border text-left transition flex items-center justify-between gap-1 text-xs ${
                          isSelected
                            ? optOutOfStock
                              ? 'border-red-400 bg-red-50 text-red-900 font-extrabold ring-2 ring-red-400/20 shadow-2xs'
                              : 'border-mango-600 bg-amber-50 text-mango-900 font-extrabold ring-2 ring-mango-500/20 shadow-2xs'
                            : optOutOfStock
                            ? 'border-red-200 bg-red-50/40 text-gray-500 font-semibold'
                            : 'border-cream-200 bg-cream-50/70 hover:bg-cream-100 text-gray-700 font-semibold'
                        }`}
                      >
                        <span className="truncate">
                          {opt.label}
                          {optOutOfStock ? ' (Out)' : ''}
                        </span>
                        <span className={isSelected ? 'text-mango-700' : 'text-gray-500'}>
                          {formatCurrency(opt.price)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {selectedPackStock <= 0 ? (
                <div
                  role="alert"
                  className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-[11px] font-semibold text-red-700"
                >
                  "{product.name} ({selectedOption?.label})" is currently out of stock.
                </div>
              ) : remainingAddable <= 0 ? (
                <div
                  role="status"
                  className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800"
                >
                  Maximum available stock ({selectedPackStock}{' '}
                  {selectedPackStock === 1 ? 'pack' : 'packs'}) is already in your cart.
                </div>
              ) : null}

              {/* Controlled Pack Count (+/- buttons capped strictly at remaining available stock) */}
              <div className="flex items-center justify-between gap-3 bg-cream-50 rounded-2xl px-3 py-2 border border-cream-200">
                <span className="text-xs font-bold text-gray-700">Packs:</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDecrementPacks}
                    disabled={!canAddSelected || packs <= 1 || loading}
                    className="w-8 h-8 rounded-xl bg-white text-gray-700 flex items-center justify-center hover:bg-cream-200 disabled:opacity-30 transition shadow-2xs"
                    aria-label={`Decrease packs for ${product.name}`}
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>

                  <span
                    className="min-w-[28px] text-center font-mono font-black text-sm text-gray-900"
                    data-testid="pack-count"
                  >
                    {canAddSelected ? packs : 0}
                  </span>

                  <button
                    type="button"
                    onClick={handleIncrementPacks}
                    disabled={!canAddSelected || packs >= remainingAddable || loading}
                    className="w-8 h-8 rounded-xl bg-white text-gray-700 flex items-center justify-center hover:bg-cream-200 disabled:opacity-30 disabled:cursor-not-allowed transition shadow-2xs"
                    aria-label={`Increase packs for ${product.name}`}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Highlighted Add to Cart Button (disabled when stock is 0 or limit reached) */}
              <button
                type="button"
                onClick={handleAddToCart}
                disabled={loading || !canAddSelected}
                className="w-full flex items-center justify-center gap-2 bg-gradient-to-r from-mango-500 to-mango-600 hover:from-mango-600 hover:to-mango-700 disabled:from-gray-200 disabled:to-gray-200 disabled:text-gray-500 disabled:cursor-not-allowed text-white font-bold py-2.5 px-4 rounded-xl shadow-sm hover:shadow transition active:scale-[0.99] text-xs"
              >
                <ShoppingBag className="w-4 h-4" />
                <span>
                  {selectedPackStock <= 0
                    ? 'Out of Stock'
                    : remainingAddable <= 0
                    ? `Max Available (${selectedPackStock}) in Cart`
                    : `Add to Cart • ${packs} × ${selectedOption?.label} (${formatCurrency(currentSubtotal)})`}
                </span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled
              className="w-full py-2.5 px-4 rounded-xl bg-gray-100 text-gray-400 font-semibold text-xs cursor-not-allowed flex items-center justify-center gap-1.5"
            >
              <span>Currently Unavailable</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
