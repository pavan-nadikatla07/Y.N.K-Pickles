import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCart } from '../../context/CartContext.jsx';
import { resolveAssetUrl } from '../../services/api.js';
import {
  Trash2,
  Plus,
  Minus,
  ArrowRight,
  ShoppingBag,
  AlertTriangle,
  ChevronLeft,
  MessageCircle,
  Package
} from 'lucide-react';
import { formatCurrency } from '../../utils/pricing.js';
import { getMaxPacksForCartEntry } from '../../utils/cart.js';

// Individual Pack-Based Cart Item Row (controlled +/- buttons AND strict stock-validated pack input)
const CartItemRow = ({
  item,
  allItems,
  updatePacks,
  removeItem,
  loading,
  manualError,
  onSetManualError
}) => {
  const p = item.product || {};
  const itemName = item.productName || p.name || 'Pickle Product';
  const itemImage = item.productImage || p.imageUrl || '';
  const packSize = item.packSize || item.packLabel || '';
  const pricePerPack = item.pricePerPack ?? item.packPrice ?? 0;
  const numberOfPacks = item.numberOfPacks ?? item.packs ?? 1;
  const maxAvailablePacks = getMaxPacksForCartEntry(item, allItems);

  const [imageError, setImageError] = useState(false);
  const [inputValue, setInputValue] = useState(String(numberOfPacks));

  useEffect(() => {
    setInputValue(String(numberOfPacks));
  }, [numberOfPacks]);

  const handleManualInputChange = (e) => {
    const raw = e.target.value;
    setInputValue(raw);

    if (raw.trim() === '') {
      onSetManualError(item.cartItemKey, `Please enter a pack quantity (1–${Math.max(1, maxAvailablePacks)}).`);
      return;
    }

    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      onSetManualError(item.cartItemKey, 'Quantity must be at least 1 pack.');
      return;
    }

    if (maxAvailablePacks <= 0) {
      onSetManualError(
        item.cartItemKey,
        `"${itemName} (${packSize})" is currently out of stock.`
      );
      return;
    }

    if (parsed > maxAvailablePacks) {
      onSetManualError(
        item.cartItemKey,
        `Requested ${parsed} packs exceeds maximum available stock (${maxAvailablePacks} ${
          maxAvailablePacks === 1 ? 'pack' : 'packs'
        }) for "${itemName} (${packSize})".`
      );
      return;
    }

    const updated = updatePacks(item.cartItemKey, parsed);
    if (updated) {
      onSetManualError(item.cartItemKey, '');
    }
  };

  const handleStep = (delta) => {
    onSetManualError(item.cartItemKey, '');
    const target = numberOfPacks + delta;
    if (target < 1 || target > maxAvailablePacks) return;
    updatePacks(item.cartItemKey, target);
  };

  const fallbackImage =
    'https://images.unsplash.com/photo-1589301760014-d929f3979dbc?auto=format&fit=crop&w=800&q=80';
  const displayImage =
    imageError || !itemImage ? fallbackImage : resolveAssetUrl(itemImage);

  return (
    <div
      className={`bg-white rounded-3xl border p-4 sm:p-5 flex flex-col gap-3 transition shadow-xs ${
        item.hasStockIssue || manualError ? 'border-amber-300 bg-amber-50/30' : 'border-cream-200'
      }`}
    >
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        {/* Product & Pack Info */}
        <div className="flex items-center gap-4 flex-1 min-w-0">
          <img
            src={displayImage}
            alt={itemName}
            onError={() => setImageError(true)}
            className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl object-cover bg-cream-100 shrink-0"
          />
          <div className="min-w-0">
            <h3 className="font-display font-bold text-gray-900 text-base leading-snug">
              {itemName}
            </h3>

            <div className="flex flex-wrap items-center gap-2 mt-1">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-amber-100 text-mango-800 border border-amber-200 text-xs font-extrabold">
                <Package className="w-3 h-3" />
                Pack Size: {packSize}
              </span>
              <span className="text-xs text-gray-500 font-medium">
                Price Per Pack:{' '}
                <strong className="text-gray-800">{formatCurrency(pricePerPack)}</strong>
              </span>
              <span
                data-testid={`max-stock-${item.cartItemKey}`}
                className={`text-[11px] font-bold ${
                  maxAvailablePacks <= 0 ? 'text-red-600' : 'text-emerald-700'
                }`}
              >
                {maxAvailablePacks <= 0
                  ? 'Out of stock (0 available)'
                  : `Max available: ${maxAvailablePacks} ${maxAvailablePacks === 1 ? 'pack' : 'packs'}`}
              </span>
            </div>

            {item.hasStockIssue && (
              <p className="mt-1.5 text-[11px] font-bold text-amber-700">
                ⚠️ {item.stockIssueReason}
              </p>
            )}
          </div>
        </div>

        {/* Strict Stock-Validated Pack Count Controls & Subtotal */}
        <div className="flex items-center justify-between sm:justify-end gap-4 sm:gap-6 w-full sm:w-auto pt-3 sm:pt-0 border-t sm:border-t-0 border-cream-100">
          <div className="flex flex-col items-center">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">
              Packs
            </span>
            <div className="flex items-center gap-1.5 bg-cream-100 rounded-xl p-1 border border-cream-200">
              <button
                type="button"
                onClick={() => handleStep(-1)}
                disabled={loading || numberOfPacks <= 1}
                className="w-8 h-8 rounded-lg bg-white text-gray-700 flex items-center justify-center hover:bg-cream-200 disabled:opacity-40 transition shadow-2xs"
                aria-label={`Decrease packs for ${itemName} (${packSize})`}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>

              <span
                className="sr-only"
                data-testid={`packs-${item.cartItemKey}`}
              >
                {numberOfPacks}
              </span>

              <input
                type="number"
                min="1"
                max={maxAvailablePacks > 0 ? maxAvailablePacks : 1}
                step="1"
                value={inputValue}
                onChange={handleManualInputChange}
                disabled={loading}
                aria-label={`Pack quantity for ${itemName} (${packSize})`}
                data-testid={`pack-input-${item.cartItemKey}`}
                className={`w-12 text-center font-mono font-black text-sm bg-white rounded-lg py-1 border focus:outline-none focus:ring-2 ${
                  manualError
                    ? 'border-red-400 text-red-700 focus:ring-red-400'
                    : 'border-cream-200 text-gray-900 focus:ring-mango-500'
                }`}
              />

              <button
                type="button"
                onClick={() => handleStep(1)}
                disabled={loading || maxAvailablePacks <= 0 || numberOfPacks >= maxAvailablePacks}
                className="w-8 h-8 rounded-lg bg-white text-gray-700 flex items-center justify-center hover:bg-cream-200 disabled:opacity-40 disabled:cursor-not-allowed transition shadow-2xs"
                aria-label={`Increase packs for ${itemName} (${packSize})`}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Subtotal */}
          <div className="text-right min-w-[90px]">
            <p className="text-xs text-gray-400">
              {numberOfPacks} × {packSize}
            </p>
            <p className="text-base font-black text-gray-900">{formatCurrency(item.subtotal)}</p>
          </div>

          {/* Remove button */}
          <button
            type="button"
            onClick={() => {
              onSetManualError(item.cartItemKey, '');
              removeItem(item.cartItemKey);
            }}
            className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition"
            title="Remove item"
            aria-label={`Remove ${itemName} (${packSize})`}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {manualError && (
        <p
          role="alert"
          data-testid={`pack-error-${item.cartItemKey}`}
          className="text-xs font-bold text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2"
        >
          {manualError}
        </p>
      )}
    </div>
  );
};

export const CartPage = () => {
  const {
    cart,
    itemCount,
    grandTotal,
    hasIssues,
    issues,
    updatePacks,
    removeItem,
    clearCart,
    refreshCart,
    loading
  } = useCart();
  const navigate = useNavigate();

  const [manualErrors, setManualErrors] = useState({});

  const handleSetManualError = (cartItemKey, errMsg) => {
    setManualErrors((prev) => {
      if (!errMsg && !prev[cartItemKey]) return prev;
      const next = { ...prev };
      if (errMsg) {
        next[cartItemKey] = errMsg;
      } else {
        delete next[cartItemKey];
      }
      return next;
    });
  };

  // Sync live prices, pack options, and stock from MongoDB when visiting cart
  useEffect(() => {
    refreshCart();
  }, [refreshCart]);

  const manualErrorMessages = Object.values(manualErrors).filter(Boolean);

  const combinedIssues = Array.from(
    new Set([
      ...(Array.isArray(issues) ? issues : []),
      ...manualErrorMessages,
      ...(() => {
        const errs = [];
        if (cart.items.length === 0) return errs;
        let expectedGrandTotal = 0;
        for (const item of cart.items) {
          const packs = item.numberOfPacks ?? item.packs;
          const price = item.pricePerPack ?? item.packPrice;
          const expectedSub = Math.round(Number(price || 0) * Number(packs || 0) * 100) / 100;

          if (!item.packSizeId || !item.packSize) {
            errs.push(`${item.productName || 'Product'}: Missing valid pack size option.`);
          } else if (!Number.isInteger(packs) || packs < 1) {
            errs.push(`${item.productName || 'Product'} (${item.packSize}): Pack count must be a positive whole number.`);
          } else if (!Number.isFinite(price) || price <= 0) {
            errs.push(`${item.productName || 'Product'} (${item.packSize}): Pack price is unavailable.`);
          } else if (Math.abs(Number(item.subtotal ?? 0) - expectedSub) >= 0.01) {
            errs.push(`${item.productName || 'Product'} (${item.packSize}): Subtotal verification failed.`);
          }
          expectedGrandTotal += expectedSub;
        }
        const roundedExpected = Math.round(expectedGrandTotal * 100) / 100;
        if (!Number.isFinite(grandTotal) || grandTotal <= 0 || Math.abs(grandTotal - roundedExpected) >= 0.01) {
          errs.push('Cart grand total verification failed. Please refresh your cart.');
        }
        return errs;
      })()
    ])
  );
  const canProceedToOrder =
    cart.items.length > 0 && !hasIssues && combinedIssues.length === 0 && !loading;

  if (cart.items.length === 0) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center">
        <div className="w-20 h-20 bg-cream-100 text-mango-600 rounded-full flex items-center justify-center mx-auto mb-4">
          <ShoppingBag className="w-10 h-10" />
        </div>
        <h2 className="text-2xl font-display font-bold text-gray-900 mb-2">Your Cart is Empty</h2>
        <p className="text-sm text-gray-500 mb-6">
          Your cart is empty. Add some delicious pickles to continue.
        </p>
        <Link
          to="/"
          className="inline-flex items-center gap-2 px-6 py-3 bg-mango-600 hover:bg-mango-700 text-white font-bold rounded-2xl transition shadow-sm"
        >
          <ChevronLeft className="w-4 h-4" />
          <span>Continue Shopping</span>
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
      {/* Header */}
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-black text-gray-900">
            Shopping Cart
          </h1>
          <p className="text-xs sm:text-sm text-gray-500 mt-1">
            Review your selected pack sizes, adjust pack counts, and order directly via WhatsApp.
          </p>
        </div>
        <button
          type="button"
          onClick={clearCart}
          className="text-xs text-red-600 hover:text-red-700 hover:underline font-medium shrink-0 ml-4"
        >
          Clear Cart
        </button>
      </div>

      {/* Stock / Availability / Pack Verification Alert */}
      {(hasIssues || combinedIssues.length > 0) && (
        <div
          role="alert"
          className="mb-6 bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3"
        >
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-800 space-y-1">
            <strong className="font-bold">Cart Updates Required Before Ordering:</strong>
            {combinedIssues.map((msg, i) => (
              <p key={i}>{msg}</p>
            ))}
          </div>
        </div>
      )}

      {/* Items List */}
      <div className="space-y-4 mb-8">
        {cart.items.map((item) => (
          <CartItemRow
            key={item.cartItemKey}
            item={item}
            allItems={cart.items}
            updatePacks={updatePacks}
            removeItem={removeItem}
            loading={loading}
            manualError={manualErrors[item.cartItemKey] || ''}
            onSetManualError={handleSetManualError}
          />
        ))}
      </div>

      {/* Highlighted Cart Total & Order via WhatsApp Card */}
      <div className="bg-white rounded-3xl border-2 border-emerald-200 p-6 shadow-md">
        <div className="flex items-center justify-between py-2 text-sm text-gray-600">
          <span>Total Packs in Cart:</span>
          <span className="font-bold text-gray-900">
            {itemCount} {itemCount === 1 ? 'pack' : 'packs'} ({cart.items.length}{' '}
            {cart.items.length === 1 ? 'selection' : 'selections'})
          </span>
        </div>

        <div className="flex items-center justify-between py-3 border-t border-cream-200">
          <span className="font-display font-black text-gray-900 text-lg sm:text-xl">
            Product Subtotal:
          </span>
          <span className="text-2xl sm:text-3xl font-black text-emerald-700">
            {formatCurrency(grandTotal)}
          </span>
        </div>

        {/* Delivery Policy Note */}
        <div className="mt-2 p-3 bg-cream-50 rounded-2xl border border-cream-200 text-xs text-gray-600 flex items-start gap-2.5">
          <span className="text-base shrink-0">🚚</span>
          <div>
            <p className="font-bold text-gray-800">
              Free Delivery within Tanuku Circle
            </p>
            <p className="text-[11px] text-gray-600 mt-0.5 leading-relaxed">
              Note: Additional delivery charges may apply for deliveries outside Tanuku. The final delivery charges will be communicated to you by the store.
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <Link
            to="/"
            className="w-full sm:w-auto px-6 py-3.5 rounded-2xl bg-cream-100 hover:bg-cream-200 text-gray-700 font-bold text-sm text-center transition"
          >
            Continue Shopping
          </Link>

          <button
            type="button"
            onClick={() => navigate('/checkout')}
            disabled={!canProceedToOrder}
            className="w-full sm:flex-1 flex items-center justify-center gap-2.5 py-4 px-6 rounded-2xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-extrabold text-sm sm:text-base shadow-lg hover:shadow-emerald-500/25 transition active:scale-[0.99]"
          >
            <MessageCircle className="w-5 h-5 fill-white/20" />
            <span>Proceed to Order • {formatCurrency(grandTotal)}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>

        {(hasIssues || combinedIssues.length > 0) && (
          <p className="text-xs text-red-600 font-medium text-center mt-3">
            Please resolve or remove unavailable or invalid items above before proceeding to order.
          </p>
        )}
      </div>
    </div>
  );
};
