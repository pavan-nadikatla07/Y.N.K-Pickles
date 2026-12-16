export const GUEST_CART_STORAGE_KEY = 'ynk_guest_cart';

export const roundMoney = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
};

const resolveStableOptionId = (opt) => {
  const rawId = opt.packSizeId || opt._id;
  if (rawId && typeof rawId !== 'object') {
    return String(rawId);
  }
  if (rawId && typeof rawId.toString === 'function') {
    const str = rawId.toString();
    if (str && str !== '[object Object]') {
      return str;
    }
  }
  return String(opt.label).trim().toLowerCase();
};

const parseExplicitPackStock = (rawStock) => {
  if (rawStock === null || rawStock === undefined || String(rawStock).trim() === '') {
    return null;
  }
  const num = Number(rawStock);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.floor(num));
};

/**
 * Resolves max purchasable packs for a pack option:
 * - Explicit pack-level `stock` is enforced independently per pack size.
 * - Legacy null/missing pack `stock` falls back cleanly to product-level `stockQuantity`.
 */
export const resolveOptionMaxPacks = (product, optionLabel, explicitPackStock = null) => {
  if (!product || product.isActive === false) return 0;

  if (explicitPackStock !== null) {
    return Math.max(0, Math.floor(Number(explicitPackStock) || 0));
  }

  const stockQty = Number(product.stockQuantity) || 0;
  if (stockQty <= 0 || product.isStockAvailable === false) return 0;

  const unitAmt = parsePackAmountInProductUnit(optionLabel, product.measurementUnit);
  if (unitAmt !== null && unitAmt > 0) {
    return Math.max(0, Math.floor((stockQty + 1e-9) / unitAmt));
  }
  return Math.max(0, Math.floor(stockQty));
};

/**
 * Returns predefined purchase pack options for a product, with pack-level stock limits
 * and safe fallback for legacy products without per-pack stock or availableQuantities.
 */
export const getEffectivePurchaseOptions = (product) => {
  if (!product) return [];

  if (Array.isArray(product.availableQuantities) && product.availableQuantities.length > 0) {
    return product.availableQuantities
      .filter((opt) => opt && opt.label && Number(opt.price) > 0)
      .map((opt) => {
        const stableId = resolveStableOptionId(opt);
        const explicitStock = parseExplicitPackStock(opt.stock);
        const availableStock = resolveOptionMaxPacks(product, opt.label, explicitStock);
        return {
          _id: stableId,
          packSizeId: stableId,
          label: String(opt.label).trim(),
          price: roundMoney(opt.price),
          stock: explicitStock,
          availableStock,
          isInStock: product.isActive !== false && availableStock > 0
        };
      });
  }

  const basePrice = roundMoney(product.price);
  if (basePrice <= 0) return [];

  const unit = product.measurementUnit || 'kg';
  const basis = Number(product.priceBasis) || 1;
  const fallbackLabel =
    (product.priceBasisUnit && String(product.priceBasisUnit).trim()) ||
    (basis > 1 ? `${basis} ${unit}` : `1 ${unit}`);
  const availableStock = resolveOptionMaxPacks(product, fallbackLabel, null);

  return [
    {
      _id: 'default',
      packSizeId: 'default',
      label: fallbackLabel,
      price: basePrice,
      stock: null,
      availableStock,
      isInStock: product.isActive !== false && availableStock > 0
    }
  ];
};

/**
 * Parses a pack label (e.g. "250 g", "1 kg", "2 pieces") into the product's measurementUnit
 * if convertible. Returns null for custom non-numeric pack labels.
 */
export const parsePackAmountInProductUnit = (packLabel, productMeasurementUnit) => {
  if (!packLabel || !productMeasurementUnit) return null;
  const match = String(packLabel)
    .trim()
    .toLowerCase()
    .match(/^(\d+(?:\.\d+)?)\s*(kg|kgs|kilogram|kilograms|g|gm|gms|gram|grams|piece|pieces|jar|jars|pc|pcs)?$/);
  if (!match) return null;

  const value = parseFloat(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;

  const rawUnit = match[2] || productMeasurementUnit;
  const normUnit = ['kg', 'kgs', 'kilogram', 'kilograms'].includes(rawUnit)
    ? 'kg'
    : ['g', 'gm', 'gms', 'gram', 'grams'].includes(rawUnit)
    ? 'g'
    : ['piece', 'pieces', 'jar', 'jars', 'pc', 'pcs'].includes(rawUnit)
    ? 'piece'
    : null;

  if (!normUnit) return null;
  if (normUnit === productMeasurementUnit) return value;
  if (normUnit === 'g' && productMeasurementUnit === 'kg') return value / 1000;
  if (normUnit === 'kg' && productMeasurementUnit === 'g') return value * 1000;
  return null;
};

/**
 * Normalizes product fields stored in guest cart snapshots
 */
export const normalizeCartProduct = (product) => {
  if (!product || !product._id) return null;
  const stockQty = Number(product.stockQuantity) || 0;
  const isActive = product.isActive !== false;
  const normalizedBase = {
    _id: String(product._id),
    name: product.name || 'Pickle Product',
    slug: product.slug || '',
    imageUrl: product.imageUrl || '',
    measurementUnit: product.measurementUnit || 'kg',
    price: Number(product.price) || 0,
    priceBasis: Number(product.priceBasis) || 1,
    priceBasisUnit: product.priceBasisUnit || '',
    availableQuantities: product.availableQuantities || [],
    stockQuantity: stockQty,
    isActive,
    isStockAvailable: isActive && product.isStockAvailable !== false
  };
  const options = getEffectivePurchaseOptions(normalizedBase);
  return {
    ...normalizedBase,
    availableQuantities: options,
    isStockAvailable: isActive && options.some((opt) => opt.availableStock > 0)
  };
};

/**
 * Computes total requested product units across legacy-pool pack sizes in cart
 * (skips pack options that track independent per-pack stock).
 */
export const getTotalRequestedUnitsForProduct = (items = [], productId, productMeasurementUnit) => {
  let total = 0;
  let hasConvertible = false;
  for (const item of items) {
    if (!item || String(item.productId || item.product?._id) !== String(productId)) continue;
    const prodOpts = getEffectivePurchaseOptions(item.product);
    const opt = prodOpts.find((o) => o.packSizeId === String(item.packSizeId || item.optionId));
    if (opt && opt.stock !== null && opt.stock !== undefined) continue;

    const label = item.packSize || item.packLabel || '';
    const packs = Number(item.numberOfPacks ?? item.packs) || 0;
    const amt = parsePackAmountInProductUnit(label, productMeasurementUnit);
    if (amt !== null) {
      hasConvertible = true;
      total += amt * packs;
    }
  }
  return hasConvertible ? Math.round(total * 1000) / 1000 : null;
};

/**
 * Returns remaining packs that can still be added from Marketplace for a selected option,
 * subtracting any packs already sitting in the cart.
 */
export const getRemainingAddablePacks = (product, selectedOption, allCartItems = []) => {
  if (!product || !selectedOption || product.isActive === false) return 0;
  const optionMax = Number(selectedOption.availableStock) || 0;
  if (optionMax <= 0) return 0;

  const targetPackId = String(selectedOption.packSizeId || selectedOption._id || '');
  const inCartForOption = (allCartItems || [])
    .filter(
      (ci) =>
        String(ci?.productId || ci?.product?._id) === String(product._id) &&
        String(ci?.packSizeId || ci?.optionId) === targetPackId
    )
    .reduce((sum, ci) => sum + (Number(ci.numberOfPacks ?? ci.packs) || 0), 0);

  if (selectedOption.stock !== null && selectedOption.stock !== undefined) {
    return Math.max(0, optionMax - inCartForOption);
  }

  // Legacy shared stock pool: account for units consumed by legacy options in cart
  const unitAmt = parsePackAmountInProductUnit(selectedOption.label, product.measurementUnit);
  if (unitAmt !== null && unitAmt > 0) {
    const usedUnits = getTotalRequestedUnitsForProduct(
      allCartItems,
      product._id,
      product.measurementUnit
    ) || 0;
    const remainingUnits = Math.max(0, Math.round((Number(product.stockQuantity || 0) - usedUnits) * 1000) / 1000);
    return Math.max(0, Math.floor((remainingUnits + 1e-9) / unitAmt));
  }

  return Math.max(0, optionMax - inCartForOption);
};

/**
 * Resolves maximum allowed total packs for a specific cart entry in CartPage
 */
export const getMaxPacksForCartEntry = (cartItem, allCartItems = []) => {
  if (!cartItem) return 0;
  if (!cartItem.product) {
    return cartItem.hasStockIssue ? 0 : Number(cartItem.availableStock ?? 0);
  }
  if (cartItem.product.isActive === false) return 0;

  const options = getEffectivePurchaseOptions(cartItem.product);
  const targetId = String(cartItem.packSizeId || cartItem.optionId || '');
  const matchedOption = options.find((opt) => opt.packSizeId === targetId);
  if (!matchedOption) return 0;

  if (matchedOption.stock !== null && matchedOption.stock !== undefined) {
    return matchedOption.availableStock;
  }

  const unitAmt = parsePackAmountInProductUnit(matchedOption.label, cartItem.product.measurementUnit);
  if (unitAmt !== null && unitAmt > 0) {
    const otherLegacyItems = (allCartItems || []).filter(
      (ci) =>
        ci &&
        ci.cartItemKey !== cartItem.cartItemKey &&
        String(ci.productId || ci.product?._id) === String(cartItem.productId)
    );
    const usedByOthers =
      getTotalRequestedUnitsForProduct(
        otherLegacyItems,
        cartItem.productId,
        cartItem.product.measurementUnit
      ) || 0;
    const availableUnits = Math.max(0, (Number(cartItem.product.stockQuantity) || 0) - usedByOthers);
    return Math.max(0, Math.floor((availableUnits + 1e-9) / unitAmt));
  }

  return matchedOption.availableStock;
};

/**
 * Computes full pack-based cart state (line subtotals, grand total, and issues).
 * Always preserves distinct (productId, packSizeId) entries as separate cart items.
 */
export const buildCartState = (rawItems = [], liveProductsMap = null) => {
  let grandTotal = 0;
  const resolved = [];
  const issues = [];
  const legacyProductRequestedUnits = new Map();
  const packRequestedTotals = new Map();

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const productId = String(rawItem.productId || rawItem.product?._id || '');
    if (!productId) continue;

    const numberOfPacks = Number(rawItem.numberOfPacks ?? rawItem.packs);
    if (!Number.isInteger(numberOfPacks) || numberOfPacks < 1) continue;

    let product = normalizeCartProduct(rawItem.product);
    if (!product && rawItem.productName) {
      product = normalizeCartProduct({
        _id: productId,
        name: rawItem.productName,
        imageUrl: rawItem.productImage || '',
        price: rawItem.pricePerPack ?? rawItem.packPrice ?? 0,
        priceBasisUnit: rawItem.packSize || rawItem.packLabel || '',
        stockQuantity: rawItem.availableStock ?? 1,
        isActive: true,
        isStockAvailable: (rawItem.availableStock ?? 1) > 0
      });
    }

    if (liveProductsMap instanceof Map) {
      const liveProduct = liveProductsMap.get(productId);
      if (liveProduct) {
        product = normalizeCartProduct(liveProduct);
      } else if (product) {
        product = {
          ...product,
          isActive: false,
          isStockAvailable: false
        };
      }
    }

    if (!product) continue;

    const options = getEffectivePurchaseOptions(product);
    const rawPackSizeId = String(rawItem.packSizeId || rawItem.optionId || '').trim();
    const rawPackSize = String(rawItem.packSize || rawItem.packLabel || '').trim();

    let matchedOption = null;
    if (rawPackSizeId) {
      matchedOption = options.find((opt) => opt.packSizeId === rawPackSizeId) || null;
    }
    if (!matchedOption && rawPackSize && !rawPackSizeId) {
      matchedOption =
        options.find((opt) => opt.label.toLowerCase() === rawPackSize.toLowerCase()) || null;
    }

    let hasIssue = false;
    let issueReason = null;
    const availableStock = matchedOption ? matchedOption.availableStock : 0;
    const isPackSpecific = Boolean(matchedOption && matchedOption.stock !== null && matchedOption.stock !== undefined);

    if (!product.isActive) {
      hasIssue = true;
      issueReason = 'Product unavailable';
      issues.push(`"${product.name}" is currently unavailable.`);
    } else if (!matchedOption) {
      hasIssue = true;
      issueReason = 'Pack size unavailable';
      issues.push(
        `Pack size "${rawPackSize || rawPackSizeId}" for "${product.name}" is no longer available.`
      );
    } else if (availableStock <= 0) {
      hasIssue = true;
      issueReason = 'Out of stock';
      issues.push(
        isPackSpecific
          ? `"${product.name} (${matchedOption.label})" is currently out of stock.`
          : `"${product.name}" is currently out of stock.`
      );
    }

    const pricePerPack = matchedOption
      ? matchedOption.price
      : roundMoney(rawItem.pricePerPack ?? rawItem.packPrice);
    const packSize = matchedOption ? matchedOption.label : rawPackSize;
    const packSizeId = matchedOption ? matchedOption.packSizeId : rawPackSizeId || 'invalid';
    const subtotal = roundMoney(pricePerPack * numberOfPacks);
    const packKey = `${productId}::${packSizeId}`;

    let unitAmt = null;
    if (!hasIssue && matchedOption) {
      packRequestedTotals.set(packKey, (packRequestedTotals.get(packKey) || 0) + numberOfPacks);
      if (!isPackSpecific) {
        unitAmt = parsePackAmountInProductUnit(matchedOption.label, product.measurementUnit);
        if (unitAmt !== null) {
          const prev = legacyProductRequestedUnits.get(productId) || 0;
          legacyProductRequestedUnits.set(
            productId,
            Math.round((prev + unitAmt * numberOfPacks) * 1000) / 1000
          );
        }
      }
    }

    resolved.push({
      cartItemKey: packKey,
      productId,
      packSizeId,
      optionId: packSizeId,
      productName: product.name,
      productImage: product.imageUrl,
      packSize,
      packLabel: packSize,
      pricePerPack,
      packPrice: pricePerPack,
      numberOfPacks,
      packs: numberOfPacks,
      availableStock,
      hasPackSpecificStock: isPackSpecific,
      unitAmt,
      subtotal,
      product,
      hasStockIssue: hasIssue,
      stockIssueReason: issueReason
    });
  }

  const items = resolved.map((row) => {
    let hasStockIssue = row.hasStockIssue;
    let stockIssueReason = row.stockIssueReason;

    if (!hasStockIssue) {
      const totalPacksForOption = packRequestedTotals.get(row.cartItemKey) || row.numberOfPacks;

      if (row.hasPackSpecificStock) {
        if (totalPacksForOption > row.availableStock) {
          hasStockIssue = true;
          stockIssueReason = `Max available: ${row.availableStock} ${row.availableStock === 1 ? 'pack' : 'packs'} (requested ${totalPacksForOption})`;
          const msg = `"${row.productName} (${row.packSize})": Only ${row.availableStock} ${
            row.availableStock === 1 ? 'pack is' : 'packs are'
          } available in stock (requested: ${totalPacksForOption}).`;
          if (!issues.includes(msg)) issues.push(msg);
        }
      } else if (row.unitAmt !== null) {
        const totalUnits = legacyProductRequestedUnits.get(row.productId);
        if (totalUnits !== undefined && totalUnits > row.product.stockQuantity) {
          hasStockIssue = true;
          stockIssueReason = `Max available: ${row.availableStock} ${row.availableStock === 1 ? 'pack' : 'packs'} (${row.product.stockQuantity} ${row.product.measurementUnit})`;
          const msg = `"${row.productName} (${row.packSize})" exceeds available stock (${row.product.stockQuantity} ${row.product.measurementUnit}, max ${row.availableStock} ${
            row.availableStock === 1 ? 'pack' : 'packs'
          }).`;
          if (!issues.includes(msg)) issues.push(msg);
        }
      } else if (totalPacksForOption > row.availableStock) {
        hasStockIssue = true;
        stockIssueReason = `Max available: ${row.availableStock} ${row.availableStock === 1 ? 'pack' : 'packs'} (requested ${totalPacksForOption})`;
        const msg = `"${row.productName} (${row.packSize})": Only ${row.availableStock} ${
          row.availableStock === 1 ? 'pack is' : 'packs are'
        } available in stock (requested: ${totalPacksForOption}).`;
        if (!issues.includes(msg)) issues.push(msg);
      }
    }

    if (!hasStockIssue) {
      grandTotal += row.subtotal;
    }

    return {
      ...row,
      hasStockIssue,
      stockIssueReason
    };
  });

  grandTotal = roundMoney(grandTotal);

  return {
    items,
    grandTotal,
    hasIssues: issues.length > 0,
    issues
  };
};

const getSafeLocalStorage = () => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
};

/**
 * Reads persisted pack-based cart items from localStorage safely.
 * Supports both new canonical fields and older schema formats safely.
 */
export const loadGuestCartFromStorage = (storage) => {
  try {
    const targetStorage = storage === undefined ? getSafeLocalStorage() : storage;
    if (!targetStorage) return buildCartState([]);
    const raw = targetStorage.getItem(GUEST_CART_STORAGE_KEY);
    if (!raw) return buildCartState([]);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return buildCartState([]);
    return buildCartState(parsed);
  } catch {
    return buildCartState([]);
  }
};

/**
 * Persists each distinct (productId, packSizeId) cart entry separately to localStorage
 * with productId, packSizeId, productName, packSize, pricePerPack, numberOfPacks, and subtotal.
 */
export const saveGuestCartToStorage = (items, storage) => {
  try {
    const targetStorage = storage === undefined ? getSafeLocalStorage() : storage;
    if (!targetStorage) return;
    const serializable = (items || [])
      .filter((item) => {
        const packId = item?.packSizeId || item?.optionId;
        const packs = Number(item?.numberOfPacks ?? item?.packs);
        return item?.productId && packId && Number.isInteger(packs) && packs >= 1;
      })
      .map((item) => {
        const packSizeId = String(item.packSizeId || item.optionId);
        const packSize = String(item.packSize || item.packLabel || '');
        const pricePerPack = roundMoney(item.pricePerPack ?? item.packPrice);
        const numberOfPacks = Number(item.numberOfPacks ?? item.packs);
        const subtotal = roundMoney(pricePerPack * numberOfPacks);
        const productName = String(item.productName || item.product?.name || '');
        const productImage = String(item.productImage || item.product?.imageUrl || '');

        return {
          cartItemKey: item.cartItemKey || `${item.productId}::${packSizeId}`,
          productId: String(item.productId),
          packSizeId,
          productName,
          productImage,
          packSize,
          pricePerPack,
          numberOfPacks,
          subtotal,
          product: normalizeCartProduct(item.product)
        };
      });
    targetStorage.setItem(GUEST_CART_STORAGE_KEY, JSON.stringify(serializable));
  } catch {
    // Ignore storage quota or private-mode errors gracefully
  }
};

/**
 * Validates customer phone number (supports 10-digit Indian mobile or 10-15 digit E.164)
 */
export const isValidCustomerPhone = (input) => {
  if (!input || typeof input !== 'string') return false;
  const digits = input.replace(/\D/g, '');
  if (digits.length === 10) {
    return /^[6-9]\d{9}$/.test(digits);
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return /^91[6-9]\d{9}$/.test(digits);
  }
  return digits.length >= 10 && digits.length <= 15;
};
