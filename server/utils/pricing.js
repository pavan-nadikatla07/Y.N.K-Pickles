/**
 * Robust currency, pack-option, and pricing calculations
 * Avoids floating point inaccuracies and enforces trusted DB pack options.
 */

export const roundMoney = (val) => Math.round((Number(val) || 0) * 100) / 100;

export const calculateItemSubtotal = (product, quantity) => {
  if (!product || !quantity || quantity <= 0) return 0;
  const basis = product.priceBasis || 1;
  const price = product.price || 0;

  // subtotal = (quantity / basis) * price
  const subtotal = (Number(quantity) / Number(basis)) * Number(price);
  return Math.round(subtotal * 100) / 100;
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
 * Resolves purchasable pack count limit for an option:
 * - If pack-level `stock` is explicitly set (>= 0), enforces it independently per pack size.
 * - Otherwise preserves legacy product-level `stockQuantity` compatibility.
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
 * Returns authoritative predefined purchase options for a product,
 * including pack-specific stock availability (`availableStock`).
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
 * if both are weight-based (g/kg) or piece-based. Returns null for custom non-numeric labels.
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
 * Validates and recalculates a guest pack-based cart strictly against live MongoDB products.
 * Preserves each distinct (productId, packSizeId) combination as a separate cart item.
 * Never trusts frontend prices, subtotals, pack labels, or stock values.
 */
export const validateGuestCartItems = (requestedItems = [], productsById = new Map()) => {
  const validatedItems = [];
  const issues = [];
  const legacyProductRequestedUnits = new Map();
  const packRequestedTotals = new Map();
  let grandTotal = 0;

  const resolvedRows = [];
  for (const reqItem of requestedItems) {
    if (!reqItem || !reqItem.productId) continue;

    const productId = String(reqItem.productId);
    const product = productsById.get(productId);
    const numberOfPacks = Number(reqItem.numberOfPacks ?? reqItem.packs);

    if (!Number.isInteger(numberOfPacks) || numberOfPacks < 1) {
      issues.push('All cart items must have at least 1 valid whole-number pack.');
      continue;
    }

    if (!product || !product.isActive) {
      issues.push(
        `"${reqItem.productName || 'A selected product'}" is no longer available.`
      );
      resolvedRows.push({
        productId,
        product: product || null,
        option: null,
        reqPackSizeId: String(reqItem.packSizeId || reqItem.optionId || ''),
        reqPackSize: String(reqItem.packSize || reqItem.packLabel || ''),
        numberOfPacks,
        availableStock: 0,
        subtotal: 0,
        hasIssue: true,
        issueReason: 'Product unavailable'
      });
      continue;
    }

    const options = getEffectivePurchaseOptions(product);
    const reqPackSizeId = String(reqItem.packSizeId || reqItem.optionId || '').trim();
    const reqPackSize = String(reqItem.packSize || reqItem.packLabel || '').trim();

    // Strict matching against DB options by packSizeId first, or exact label only if id absent
    let matchedOption = null;
    if (reqPackSizeId) {
      matchedOption = options.find((opt) => opt.packSizeId === reqPackSizeId) || null;
    }
    if (!matchedOption && reqPackSize && !reqPackSizeId) {
      matchedOption =
        options.find((opt) => opt.label.toLowerCase() === reqPackSize.toLowerCase()) || null;
    }

    if (!matchedOption) {
      issues.push(
        `The selected pack size "${reqPackSize || reqPackSizeId}" for "${product.name}" is no longer available.`
      );
      resolvedRows.push({
        productId,
        product,
        option: null,
        reqPackSizeId,
        reqPackSize,
        numberOfPacks,
        availableStock: 0,
        subtotal: 0,
        hasIssue: true,
        issueReason: 'Pack size no longer available'
      });
      continue;
    }

    const availableStock = matchedOption.availableStock;
    const isPackSpecific = matchedOption.stock !== null && matchedOption.stock !== undefined;
    const packKey = `${productId}::${matchedOption.packSizeId}`;

    if (availableStock <= 0) {
      issues.push(
        isPackSpecific
          ? `"${product.name} (${matchedOption.label})" is currently out of stock.`
          : `"${product.name}" is currently out of stock.`
      );
      resolvedRows.push({
        productId,
        product,
        option: matchedOption,
        reqPackSizeId: matchedOption.packSizeId,
        reqPackSize: matchedOption.label,
        numberOfPacks,
        availableStock: 0,
        subtotal: roundMoney(matchedOption.price * numberOfPacks),
        hasIssue: true,
        issueReason: 'Out of stock'
      });
      continue;
    }

    // Track total packs requested per (productId, packSizeId) to catch split duplicate payloads
    packRequestedTotals.set(packKey, (packRequestedTotals.get(packKey) || 0) + numberOfPacks);

    let unitAmount = null;
    if (!isPackSpecific) {
      unitAmount = parsePackAmountInProductUnit(matchedOption.label, product.measurementUnit);
      if (unitAmount !== null) {
        const prevUnits = legacyProductRequestedUnits.get(productId) || 0;
        legacyProductRequestedUnits.set(
          productId,
          Math.round((prevUnits + unitAmount * numberOfPacks) * 1000) / 1000
        );
      }
    }

    resolvedRows.push({
      productId,
      product,
      option: matchedOption,
      reqPackSizeId: matchedOption.packSizeId,
      reqPackSize: matchedOption.label,
      numberOfPacks,
      availableStock,
      isPackSpecific,
      packKey,
      unitAmount,
      subtotal: roundMoney(matchedOption.price * numberOfPacks),
      hasIssue: false,
      issueReason: null
    });
  }

  for (const row of resolvedRows) {
    const product = row.product;
    let hasStockIssue = row.hasIssue;
    let stockIssueReason = row.issueReason;

    if (!hasStockIssue && product && row.option) {
      const totalPacksForOption = packRequestedTotals.get(row.packKey) || row.numberOfPacks;

      if (row.isPackSpecific) {
        if (totalPacksForOption > row.availableStock) {
          hasStockIssue = true;
          stockIssueReason = `Max available: ${row.availableStock} ${row.availableStock === 1 ? 'pack' : 'packs'} (requested ${totalPacksForOption})`;
          const msg = `"${product.name} (${row.option.label})": Only ${row.availableStock} ${
            row.availableStock === 1 ? 'pack is' : 'packs are'
          } available in stock (requested: ${totalPacksForOption}). Please update your cart.`;
          if (!issues.includes(msg)) issues.push(msg);
        }
      } else if (row.unitAmount !== null) {
        const totalRequested = legacyProductRequestedUnits.get(row.productId);
        if (totalRequested !== undefined && totalRequested > product.stockQuantity) {
          hasStockIssue = true;
          stockIssueReason = `Max available: ${row.availableStock} ${row.availableStock === 1 ? 'pack' : 'packs'} (${product.stockQuantity} ${product.measurementUnit} total)`;
          const msg = `"${product.name} (${row.option.label})" exceeds available stock (maximum ${row.availableStock} ${
            row.availableStock === 1 ? 'pack' : 'packs'} / ${product.stockQuantity} ${product.measurementUnit}). Please update your cart.`;
          if (!issues.includes(msg)) issues.push(msg);
        }
      } else if (totalPacksForOption > row.availableStock) {
        hasStockIssue = true;
        stockIssueReason = `Max available: ${row.availableStock} ${row.availableStock === 1 ? 'pack' : 'packs'} (requested ${totalPacksForOption})`;
        const msg = `"${product.name} (${row.option.label})": Only ${row.availableStock} ${
          row.availableStock === 1 ? 'pack is' : 'packs are'
        } available in stock (requested: ${totalPacksForOption}).`;
        if (!issues.includes(msg)) issues.push(msg);
      }
    }

    if (!hasStockIssue) {
      grandTotal += row.subtotal;
    }

    const packSizeId = row.option ? row.option.packSizeId : row.reqPackSizeId || 'invalid';
    const packSize = row.option ? row.option.label : row.reqPackSize || '';
    const pricePerPack = row.option ? row.option.price : 0;

    validatedItems.push({
      cartItemKey: `${row.productId}::${packSizeId}`,
      productId: row.productId,
      packSizeId,
      optionId: packSizeId,
      productName: product ? product.name : '',
      productImage: product ? product.imageUrl : '',
      packSize,
      packLabel: packSize,
      pricePerPack,
      packPrice: pricePerPack,
      numberOfPacks: row.numberOfPacks,
      packs: row.numberOfPacks,
      availableStock: row.availableStock,
      hasPackSpecificStock: Boolean(row.isPackSpecific),
      subtotal: row.subtotal,
      hasStockIssue,
      stockIssueReason,
      product: product
        ? {
            _id: String(product._id),
            name: product.name,
            slug: product.slug,
            imageUrl: product.imageUrl,
            measurementUnit: product.measurementUnit,
            price: product.price,
            priceBasis: product.priceBasis,
            priceBasisUnit: product.priceBasisUnit,
            availableQuantities: getEffectivePurchaseOptions(product),
            stockQuantity: product.stockQuantity,
            isActive: product.isActive,
            isStockAvailable:
              product.isActive !== false &&
              getEffectivePurchaseOptions(product).some((o) => o.availableStock > 0)
          }
        : null
    });
  }

  grandTotal = roundMoney(grandTotal);

  return {
    items: validatedItems,
    grandTotal,
    hasIssues: issues.length > 0,
    issues
  };
};

export const calculateCartDetails = (items) => {
  let grandTotal = 0;
  const validatedItems = [];
  const issues = [];

  for (const item of items) {
    const product = item.product;
    if (!product) {
      issues.push('An item in your cart is no longer available.');
      continue;
    }

    if (!product.isActive) {
      issues.push(`"${product.name}" is currently unavailable and has been marked inactive.`);
    }

    const options = getEffectivePurchaseOptions(product);
    const packSizeId = item.packSizeId ? String(item.packSizeId) : '';
    const matchedOption = packSizeId
      ? options.find((opt) => opt.packSizeId === packSizeId)
      : options[0] || null;

    let subtotal;
    let packSize = item.packSize || '';
    let pricePerPack = product.price;
    const numberOfPacks = Number(item.numberOfPacks || item.quantity || 1);

    if (matchedOption) {
      packSize = matchedOption.label;
      pricePerPack = matchedOption.price;
      subtotal = roundMoney(matchedOption.price * numberOfPacks);
    } else {
      subtotal = calculateItemSubtotal(product, Number(item.quantity));
    }

    const availableStock = matchedOption ? matchedOption.availableStock : Math.floor(product.stockQuantity || 0);
    const isPackSpecific = Boolean(matchedOption && matchedOption.stock !== null && matchedOption.stock !== undefined);
    const requestedQty = Number(item.quantity);
    const isAvailable = product.isActive && availableStock > 0;
    const exceedsStock = isPackSpecific
      ? numberOfPacks > availableStock
      : requestedQty > product.stockQuantity || numberOfPacks > availableStock;

    if (exceedsStock && isAvailable) {
      issues.push(
        `"${product.name} (${packSize})": Maximum available stock is ${availableStock} ${
          availableStock === 1 ? 'pack' : 'packs'
        } (requested: ${numberOfPacks}).`
      );
    }

    if (isAvailable && !exceedsStock) {
      grandTotal += subtotal;
    }

    const effectivePackId = matchedOption ? matchedOption.packSizeId : packSizeId || 'default';

    validatedItems.push({
      cartItemKey: `${String(product._id)}::${effectivePackId}`,
      productId: String(product._id),
      packSizeId: effectivePackId,
      productName: product.name,
      productImage: product.imageUrl,
      packSize,
      pricePerPack,
      numberOfPacks,
      availableStock,
      hasPackSpecificStock: isPackSpecific,
      product: {
        _id: product._id,
        name: product.name,
        slug: product.slug,
        imageUrl: product.imageUrl,
        measurementUnit: product.measurementUnit,
        price: product.price,
        priceBasis: product.priceBasis,
        priceBasisUnit: product.priceBasisUnit,
        availableQuantities: options,
        stockQuantity: product.stockQuantity,
        isActive: product.isActive,
        isStockAvailable: options.some((o) => o.availableStock > 0)
      },
      quantity: requestedQty,
      subtotal,
      hasStockIssue: exceedsStock || !isAvailable,
      stockIssueReason: !product.isActive
        ? 'Product inactive'
        : availableStock <= 0
        ? 'Out of stock'
        : exceedsStock
        ? `Max available: ${availableStock} ${availableStock === 1 ? 'pack' : 'packs'}`
        : null
    });
  }

  grandTotal = Math.round(grandTotal * 100) / 100;

  return {
    items: validatedItems,
    grandTotal,
    hasIssues: issues.length > 0,
    issues
  };
};
