import { Product } from '../models/Product.js';
import { StockDeduction } from '../models/StockDeduction.js';
import { getEffectivePurchaseOptions, parsePackAmountInProductUnit } from './pricing.js';

export class InventoryError extends Error {
  constructor(message, statusCode = 400, code = 'INVENTORY_ERROR', details = null) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * Compensates previously applied atomic conditional stock increments when
 * another item in the same multi-line order batch fails concurrency validation.
 */
const rollbackDeductions = async (applied) => {
  for (let i = applied.length - 1; i >= 0; i--) {
    const entry = applied[i];
    try {
      if (entry.mode === 'pack') {
        await Product.findOneAndUpdate(
          {
            _id: entry.productId,
            'availableQuantities._id': entry.optObjectId
          },
          {
            $inc: {
              'availableQuantities.$.stock': entry.packs,
              ...(entry.syncProductTotal ? { stockQuantity: entry.packs } : {})
            },
            $set: { isStockAvailable: true }
          }
        );
      } else {
        await Product.findOneAndUpdate(
          { _id: entry.productId },
          {
            $inc: { stockQuantity: entry.units },
            $set: { isStockAvailable: true }
          }
        );
      }
    } catch (rbErr) {
      console.error('[Inventory Rollback Error]:', rbErr.message);
    }
  }
};

/**
 * Syncs product-level stockQuantity / isStockAvailable conditionally after pack deductions
 * without risking clobbering concurrent pack updates.
 */
const syncProductAvailabilityAfterPackUpdate = async (productId) => {
  const latest = await Product.findById(productId);
  if (!latest) return;

  const opts = Array.isArray(latest.availableQuantities) ? latest.availableQuantities : [];
  const allExplicit =
    opts.length > 0 &&
    opts.every((o) => o && o.stock !== null && o.stock !== undefined && Number.isFinite(Number(o.stock)));

  if (allExplicit) {
    const totalPacks = opts.reduce((sum, o) => sum + Math.max(0, Math.floor(Number(o.stock) || 0)), 0);
    await Product.updateOne(
      { _id: productId },
      {
        $set: {
          stockQuantity: totalPacks,
          isStockAvailable: opts.some((o) => Number(o.stock) > 0)
        }
      }
    );
  }
};

/**
 * Atomically reserves / deducts inventory for a verified accepted order.
 * - Uses MongoDB conditional `$gte` `findOneAndUpdate` so concurrent requests cannot oversell.
 * - Enforces idempotency via unique `orderReference` in `StockDeduction` to prevent duplicate deductions.
 * - Rolls back all partial deductions and removes lock if any item fails stock checks.
 *
 * NOTE: Should ONLY be invoked at a verified order-acceptance stage (never merely on WhatsApp link open).
 */
export const deductOrderStockAtomically = async ({
  orderReference,
  items = [],
  adminId = null,
  notes = ''
}) => {
  const cleanRef = String(orderReference || '').trim();
  if (!cleanRef) {
    throw new InventoryError('A unique order reference ID is required to prevent duplicate stock deductions.', 400, 'ORDER_REFERENCE_REQUIRED');
  }

  if (!Array.isArray(items) || items.length === 0) {
    throw new InventoryError('At least one product item is required for stock deduction.', 400, 'EMPTY_ITEMS');
  }

  // Merge identical (productId, packSizeId) quantities in this single order before atomic conditional updates
  const consolidatedMap = new Map();
  for (const rawItem of items) {
    const productId = String(rawItem?.productId || '').trim();
    const packSizeId = String(rawItem?.packSizeId || rawItem?.optionId || '').trim();
    const requestedPacks = Number(rawItem?.numberOfPacks ?? rawItem?.packs ?? rawItem?.quantity);

    if (!productId || !/^[0-9a-fA-F]{24}$/.test(productId)) {
      throw new InventoryError('Valid product ID is required.', 400, 'INVALID_PRODUCT_ID');
    }
    if (!Number.isInteger(requestedPacks) || requestedPacks < 1) {
      throw new InventoryError('Each item quantity must be a positive whole number of packs.', 400, 'INVALID_PACK_COUNT');
    }

    const key = `${productId}::${packSizeId}`;
    const existing = consolidatedMap.get(key);
    if (existing) {
      existing.numberOfPacks += requestedPacks;
    } else {
      consolidatedMap.set(key, { productId, packSizeId, numberOfPacks: requestedPacks });
    }
  }

  const consolidatedItems = Array.from(consolidatedMap.values());

  // 1. Insert idempotency lock first to prevent duplicate or concurrent identical orderReference deductions
  try {
    await StockDeduction.create({
      orderReference: cleanRef,
      adminUser: adminId,
      notes: String(notes || '').trim(),
      items: []
    });
  } catch (err) {
    if (err && err.code === 11000) {
      throw new InventoryError(
        `Stock has already been deducted for order reference "${cleanRef}". Duplicate deduction blocked.`,
        409,
        'DUPLICATE_DEDUCTION'
      );
    }
    throw err;
  }

  const applied = [];
  const recordedItems = [];

  try {
    for (const line of consolidatedItems) {
      const product = await Product.findById(line.productId);
      if (!product || !product.isActive) {
        throw new InventoryError(
          'Requested product was not found or is currently inactive.',
          400,
          'PRODUCT_UNAVAILABLE'
        );
      }

      const options = getEffectivePurchaseOptions(product);
      const matchedOpt = line.packSizeId
        ? options.find((opt) => opt.packSizeId === line.packSizeId)
        : options[0] || null;

      if (!matchedOpt) {
        throw new InventoryError(
          `Selected pack size "${line.packSizeId}" is invalid for "${product.name}".`,
          400,
          'INVALID_PACK_OPTION'
        );
      }

      const hasPackSpecificStock =
        matchedOpt.stock !== null && matchedOpt.stock !== undefined;

      if (hasPackSpecificStock) {
        const subdoc = product.availableQuantities.find(
          (o) => String(o._id) === matchedOpt.packSizeId
        );
        if (!subdoc) {
          throw new InventoryError(
            `Pack option "${matchedOpt.label}" could not be resolved cleanly for atomic update.`,
            400,
            'INVALID_PACK_OPTION'
          );
        }

        // Atomic conditional update: ONLY deducts if current pack stock >= requestedPacks
        const updated = await Product.findOneAndUpdate(
          {
            _id: product._id,
            isActive: true,
            availableQuantities: {
              $elemMatch: {
                _id: subdoc._id,
                stock: { $gte: line.numberOfPacks }
              }
            }
          },
          {
            $inc: { 'availableQuantities.$.stock': -line.numberOfPacks }
          },
          { new: true }
        );

        if (!updated) {
          const freshQuery = Product.findById(product._id);
          const fresh = typeof freshQuery?.lean === 'function' ? await freshQuery.lean() : await freshQuery;
          const freshOpt = fresh?.availableQuantities?.find(
            (o) => String(o._id) === matchedOpt.packSizeId
          );
          const currentLeft = Math.max(0, Math.floor(Number(freshOpt?.stock) || 0));
          throw new InventoryError(
            currentLeft <= 0
              ? `"${product.name} (${matchedOpt.label})" is out of stock (0 packs remaining).`
              : `Insufficient stock for "${product.name} (${matchedOpt.label})". Requested ${line.numberOfPacks} packs, only ${currentLeft} remaining.`,
            400,
            'INSUFFICIENT_STOCK',
            { productId: line.productId, packSizeId: matchedOpt.packSizeId, availableStock: currentLeft }
          );
        }

        const allExplicit =
          Array.isArray(updated.availableQuantities) &&
          updated.availableQuantities.every((o) => o.stock !== null && o.stock !== undefined);
        if (allExplicit) {
          await syncProductAvailabilityAfterPackUpdate(product._id);
        }

        applied.push({
          mode: 'pack',
          productId: product._id,
          optObjectId: subdoc._id,
          packs: line.numberOfPacks,
          syncProductTotal: allExplicit
        });
      } else {
        // Legacy product-level unit deduction with atomic `$gte` guard
        const unitAmt = parsePackAmountInProductUnit(matchedOpt.label, product.measurementUnit);
        const requiredUnits =
          unitAmt !== null
            ? Math.round(unitAmt * line.numberOfPacks * 1000) / 1000
            : line.numberOfPacks;

        const updated = await Product.findOneAndUpdate(
          {
            _id: product._id,
            isActive: true,
            stockQuantity: { $gte: requiredUnits }
          },
          {
            $inc: { stockQuantity: -requiredUnits }
          },
          { new: true }
        );

        if (!updated) {
          const freshQuery = Product.findById(product._id);
          const fresh = typeof freshQuery?.lean === 'function' ? await freshQuery.lean() : await freshQuery;
          const currentQty = Number(fresh?.stockQuantity) || 0;
          throw new InventoryError(
            `Insufficient stock for "${product.name} (${matchedOpt.label})". Available: ${currentQty} ${product.measurementUnit}.`,
            400,
            'INSUFFICIENT_STOCK',
            { productId: line.productId, packSizeId: matchedOpt.packSizeId, availableUnits: currentQty }
          );
        }

        if (updated.stockQuantity <= 0) {
          await Product.updateOne(
            { _id: product._id, stockQuantity: { $lte: 0 } },
            { $set: { stockQuantity: 0, isStockAvailable: false } }
          );
        }

        applied.push({
          mode: 'legacy',
          productId: product._id,
          units: requiredUnits
        });
      }

      recordedItems.push({
        productId: product._id,
        packSizeId: matchedOpt.packSizeId,
        packSize: matchedOpt.label,
        numberOfPacks: line.numberOfPacks
      });
    }

    await StockDeduction.updateOne(
      { orderReference: cleanRef },
      { $set: { items: recordedItems } }
    );

    return {
      success: true,
      orderReference: cleanRef,
      deductedItems: recordedItems
    };
  } catch (err) {
    await rollbackDeductions(applied);
    await StockDeduction.deleteOne({ orderReference: cleanRef }).catch(() => {});
    throw err;
  }
};
