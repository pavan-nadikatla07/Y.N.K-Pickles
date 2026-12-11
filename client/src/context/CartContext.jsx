import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { api } from '../services/api.js';
import { useToast } from './ToastContext.jsx';
import {
  buildCartState,
  loadGuestCartFromStorage,
  saveGuestCartToStorage,
  normalizeCartProduct,
  getEffectivePurchaseOptions,
  parsePackAmountInProductUnit,
  getTotalRequestedUnitsForProduct,
  roundMoney
} from '../utils/cart.js';

const CartContext = createContext(null);

export const CartProvider = ({ children }) => {
  const { success, error } = useToast();

  const [cart, setCart] = useState(() => loadGuestCartFromStorage());
  const [loading, setLoading] = useState(false);

  const cartItemsRef = useRef(cart.items);
  useEffect(() => {
    cartItemsRef.current = cart.items;
  }, [cart.items]);

  const commitCart = useCallback((nextCart) => {
    cartItemsRef.current = nextCart.items;
    setCart(nextCart);
    saveGuestCartToStorage(nextCart.items);
    return nextCart;
  }, []);

  /**
   * Reconciles localStorage guest cart against authoritative backend MongoDB validation
   * while preserving every distinct (productId, packSizeId) entry separately.
   */
  const refreshCart = useCallback(
    async ({ throwOnError = false } = {}) => {
      const currentItems = cartItemsRef.current;
      if (!currentItems || currentItems.length === 0) {
        const empty = buildCartState([]);
        return commitCart(empty);
      }

      try {
        setLoading(true);
        const payload = currentItems.map((item) => ({
          productId: item.productId,
          packSizeId: item.packSizeId || item.optionId,
          packSize: item.packSize || item.packLabel,
          numberOfPacks: item.numberOfPacks ?? item.packs,
          productName: item.productName || item.product?.name || ''
        }));

        let data;
        try {
          data = await api.validateGuestCart(payload);
        } catch (firstErr) {
          // One quick automatic retry on transient 502/503 DB reconnect or network glitch
          const isTransient = firstErr?.status === 502 || firstErr?.status === 503 || firstErr?.name === 'TypeError';
          if (throwOnError && isTransient) {
            await new Promise((r) => setTimeout(r, 150));
            data = await api.validateGuestCart(payload);
          } else {
            throw firstErr;
          }
        }

        if (data.success && data.cart) {
          // When server flags unavailable/deleted items (product: null), keep authoritative server cart
          // so issues are never silently dropped on the client.
          const nextCart = data.cart.hasIssues
            ? {
                items: data.cart.items || [],
                grandTotal: roundMoney(data.cart.grandTotal),
                hasIssues: true,
                issues: Array.isArray(data.cart.issues) ? data.cart.issues : []
              }
            : buildCartState(data.cart.items);
          return commitCart(nextCart);
        }
        return buildCartState(currentItems);
      } catch (err) {
        if (throwOnError) {
          throw err;
        }
        console.warn('Could not sync cart with live catalog:', err.message);
        return buildCartState(currentItems);
      } finally {
        setLoading(false);
      }
    },
    [commitCart]
  );

  useEffect(() => {
    refreshCart();
  }, [refreshCart]);

  /**
   * Adds a product + predefined pack option + pack count to the guest cart.
   * Uniquely identifies each cart entry by (productId, packSizeId) so different
   * pack sizes of the same pickle always remain separate cart items.
   */
  const addToCart = useCallback(
    async (product, selectedOption, packs = 1) => {
      const packsToAdd = Math.floor(Number(packs));
      if (!Number.isInteger(packsToAdd) || packsToAdd < 1) {
        error('Please select at least 1 pack.');
        return false;
      }

      const normalized = normalizeCartProduct(product);
      if (!normalized || !normalized.isActive) {
        error('This product is currently unavailable.');
        return false;
      }

      if (normalized.stockQuantity <= 0 || !normalized.isStockAvailable) {
        error(`"${normalized.name}" is currently out of stock.`);
        return false;
      }

      const options = getEffectivePurchaseOptions(normalized);
      const requestedPackId =
        typeof selectedOption === 'object' && selectedOption !== null
          ? String(selectedOption.packSizeId || selectedOption._id || selectedOption.label)
          : String(selectedOption || '');

      const matchedOption = options.find((opt) => opt.packSizeId === requestedPackId);
      if (!matchedOption) {
        error('Please choose a valid pack size option.');
        return false;
      }

      const packSizeId = matchedOption.packSizeId;
      const cartItemKey = `${normalized._id}::${packSizeId}`;
      const currentItems = [...cartItemsRef.current];

      // Match ONLY when BOTH productId AND packSizeId match
      const existingIndex = currentItems.findIndex(
        (item) =>
          String(item.productId) === normalized._id &&
          String(item.packSizeId || item.optionId) === packSizeId
      );

      const candidateItems = [...currentItems];
      if (existingIndex > -1) {
        const existingPacks = Number(
          currentItems[existingIndex].numberOfPacks ?? currentItems[existingIndex].packs
        );
        const updatedPacks = existingPacks + packsToAdd;
        candidateItems[existingIndex] = {
          ...currentItems[existingIndex],
          cartItemKey,
          productId: normalized._id,
          packSizeId,
          productName: normalized.name,
          productImage: normalized.imageUrl,
          packSize: matchedOption.label,
          pricePerPack: matchedOption.price,
          numberOfPacks: updatedPacks,
          subtotal: roundMoney(matchedOption.price * updatedPacks),
          product: normalized
        };
      } else {
        candidateItems.push({
          cartItemKey,
          productId: normalized._id,
          packSizeId,
          productName: normalized.name,
          productImage: normalized.imageUrl,
          packSize: matchedOption.label,
          pricePerPack: matchedOption.price,
          numberOfPacks: packsToAdd,
          subtotal: roundMoney(matchedOption.price * packsToAdd),
          product: normalized
        });
      }

      // Check aggregate convertible stock across all pack sizes of this product
      const totalRequestedUnits = getTotalRequestedUnitsForProduct(
        candidateItems,
        normalized._id,
        normalized.measurementUnit
      );
      if (totalRequestedUnits !== null && totalRequestedUnits > normalized.stockQuantity) {
        error(
          `Available stock for "${normalized.name}" is ${normalized.stockQuantity} ${normalized.measurementUnit}.`
        );
        return false;
      }

      const nextCart = buildCartState(candidateItems);
      commitCart(nextCart);
      success(`Added ${packsToAdd} × ${matchedOption.label} (${normalized.name}) to cart!`);
      return true;
    },
    [commitCart, error, success]
  );

  /**
   * Updates pack count independently for a single (productId, packSizeId) entry.
   * Never affects other pack sizes of the same product or allows < 1 pack.
   */
  const updatePacks = useCallback(
    (cartItemKey, nextPacks) => {
      const parsedPacks = Math.floor(Number(nextPacks));
      if (!Number.isInteger(parsedPacks) || parsedPacks < 1) {
        return;
      }

      const currentItems = [...cartItemsRef.current];
      const existingIndex = currentItems.findIndex((item) => item.cartItemKey === cartItemKey);
      if (existingIndex === -1) return;

      const existingItem = currentItems[existingIndex];
      const existingPacks = Number(existingItem.numberOfPacks ?? existingItem.packs);
      const candidateItems = [...currentItems];
      candidateItems[existingIndex] = {
        ...existingItem,
        numberOfPacks: parsedPacks,
        packs: parsedPacks,
        subtotal: roundMoney((existingItem.pricePerPack ?? existingItem.packPrice) * parsedPacks)
      };

      // When increasing packs, verify convertible aggregate stock
      if (parsedPacks > existingPacks && existingItem.product) {
        const label = existingItem.packSize || existingItem.packLabel;
        const unitAmt = parsePackAmountInProductUnit(
          label,
          existingItem.product.measurementUnit
        );
        if (unitAmt !== null) {
          const totalUnits = getTotalRequestedUnitsForProduct(
            candidateItems,
            existingItem.productId,
            existingItem.product.measurementUnit
          );
          if (totalUnits !== null && totalUnits > existingItem.product.stockQuantity) {
            error(
              `Available stock for "${existingItem.product.name}" is ${existingItem.product.stockQuantity} ${existingItem.product.measurementUnit}.`
            );
            return;
          }
        }
      }

      commitCart(buildCartState(candidateItems));
    },
    [commitCart, error]
  );

  /**
   * Removes ONLY the specific (productId, packSizeId) cart entry, leaving other
   * pack sizes of the same product untouched.
   */
  const removeItem = useCallback(
    (cartItemKey) => {
      const filtered = cartItemsRef.current.filter((item) => item.cartItemKey !== cartItemKey);
      commitCart(buildCartState(filtered));
      success('Item removed from cart.');
    },
    [commitCart, success]
  );

  /**
   * Clears the entire guest cart
   */
  const clearCart = useCallback(() => {
    commitCart(buildCartState([]));
  }, [commitCart]);

  const itemCount = (cart?.items || []).reduce(
    (acc, item) => acc + (Number(item?.numberOfPacks ?? item?.packs) > 0 ? Number(item?.numberOfPacks ?? item?.packs) : 0),
    0
  );

  const value = {
    cart,
    itemCount,
    grandTotal: cart.grandTotal,
    hasIssues: cart.hasIssues,
    issues: cart.issues,
    loading,
    refreshCart,
    addToCart,
    updatePacks,
    removeItem,
    clearCart
  };

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
};

export const useCart = () => {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
};
