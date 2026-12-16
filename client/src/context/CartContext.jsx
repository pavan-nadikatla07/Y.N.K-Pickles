import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { api } from '../services/api.js';
import { useToast } from './ToastContext.jsx';
import {
  buildCartState,
  loadGuestCartFromStorage,
  saveGuestCartToStorage,
  normalizeCartProduct,
  getEffectivePurchaseOptions,
  getRemainingAddablePacks,
  getMaxPacksForCartEntry,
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
    async ({ throwOnError = false, strict = false } = {}) => {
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
          data = await api.validateGuestCart(payload, strict);
        } catch (firstErr) {
          // Persist authoritative server stock issues without altering requested counts on HTTP 400
          if (firstErr?.status === 400 && firstErr?.data?.cart) {
            const invalidCart = {
              items: firstErr.data.cart.items || [],
              grandTotal: roundMoney(firstErr.data.cart.grandTotal),
              hasIssues: true,
              issues: Array.isArray(firstErr.data.cart.issues)
                ? firstErr.data.cart.issues
                : [firstErr.message]
            };
            commitCart(invalidCart);
          }

          // One quick automatic retry on transient 502/503 DB reconnect or network glitch
          const isTransient = firstErr?.status === 502 || firstErr?.status === 503 || firstErr?.name === 'TypeError';
          if (throwOnError && isTransient) {
            await new Promise((r) => setTimeout(r, 150));
            data = await api.validateGuestCart(payload, strict);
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

      if (matchedOption.availableStock <= 0) {
        error(`"${normalized.name} (${matchedOption.label})" is currently out of stock.`);
        return false;
      }

      const currentItems = [...cartItemsRef.current];
      const remainingAddable = getRemainingAddablePacks(normalized, matchedOption, currentItems);
      if (remainingAddable <= 0) {
        error(
          `Maximum available stock (${matchedOption.availableStock} ${
            matchedOption.availableStock === 1 ? 'pack' : 'packs'
          }) for "${normalized.name} (${matchedOption.label})" is already in your cart.`
        );
        return false;
      }

      if (packsToAdd > remainingAddable) {
        error(
          `Only ${remainingAddable} more ${
            remainingAddable === 1 ? 'pack' : 'packs'
          } available for "${normalized.name} (${matchedOption.label})" (max ${matchedOption.availableStock} total).`
        );
        return false;
      }

      const packSizeId = matchedOption.packSizeId;
      const cartItemKey = `${normalized._id}::${packSizeId}`;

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
          availableStock: matchedOption.availableStock,
          hasPackSpecificStock: matchedOption.stock !== null && matchedOption.stock !== undefined,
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
          availableStock: matchedOption.availableStock,
          hasPackSpecificStock: matchedOption.stock !== null && matchedOption.stock !== undefined,
          subtotal: roundMoney(matchedOption.price * packsToAdd),
          product: normalized
        });
      }

      const nextCart = buildCartState(candidateItems);
      if (nextCart.hasIssues) {
        const relevantIssue = nextCart.issues.find((msg) => msg.includes(normalized.name));
        if (relevantIssue) {
          error(relevantIssue);
          return false;
        }
      }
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
      if (!Number.isInteger(parsedPacks) || parsedPacks < 1 || Number(nextPacks) !== parsedPacks) {
        error('Quantity must be at least 1 pack.');
        return false;
      }

      const currentItems = [...cartItemsRef.current];
      const existingIndex = currentItems.findIndex((item) => item.cartItemKey === cartItemKey);
      if (existingIndex === -1) return false;

      const existingItem = currentItems[existingIndex];
      const maxAllowed = getMaxPacksForCartEntry(existingItem, currentItems);

      if (maxAllowed <= 0) {
        error(`"${existingItem.productName} (${existingItem.packSize})" is currently out of stock.`);
        return false;
      }

      if (parsedPacks > maxAllowed) {
        error(
          `Only ${maxAllowed} ${
            maxAllowed === 1 ? 'pack is' : 'packs are'
          } available in stock for "${existingItem.productName} (${existingItem.packSize})".`
        );
        return false;
      }

      const candidateItems = [...currentItems];
      candidateItems[existingIndex] = {
        ...existingItem,
        numberOfPacks: parsedPacks,
        packs: parsedPacks,
        subtotal: roundMoney((existingItem.pricePerPack ?? existingItem.packPrice) * parsedPacks)
      };

      commitCart(buildCartState(candidateItems));
      return true;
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
