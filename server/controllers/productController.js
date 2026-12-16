import { Product } from '../models/Product.js';
import { getEffectivePurchaseOptions, validateGuestCartItems } from '../utils/pricing.js';

/**
 * Get active products for customer marketplace
 * Displays active products with availability status derived from stock
 * and effective predefined purchase quantity options.
 */
export const getActiveProducts = async (req, res, next) => {
  try {
    const { search, unit } = req.query;

    const filter = { isActive: true };

    if (search && search.trim()) {
      filter.$or = [
        { name: { $regex: search.trim(), $options: 'i' } },
        { description: { $regex: search.trim(), $options: 'i' } }
      ];
    }

    if (unit && ['kg', 'g', 'piece'].includes(unit)) {
      filter.measurementUnit = unit;
    }

    const products = await Product.find(filter)
      .sort({ isStockAvailable: -1, createdAt: -1 })
      .lean();

    // Map availability and authoritative predefined pack options accurately
    const formatted = products.map((p) => {
      const effectiveOptions = getEffectivePurchaseOptions(p);
      return {
        ...p,
        availableQuantities: effectiveOptions,
        isStockAvailable:
          p.isActive !== false &&
          p.isStockAvailable !== false &&
          effectiveOptions.some((opt) => opt.availableStock > 0)
      };
    });

    res.status(200).json({
      success: true,
      count: formatted.length,
      products: formatted
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get single active product by ID or slug
 */
export const getProductById = async (req, res, next) => {
  try {
    const { id } = req.params;

    const isObjectId = /^[0-9a-fA-F]{24}$/.test(id);
    const filter = isObjectId ? { _id: id, isActive: true } : { slug: id, isActive: true };

    const product = await Product.findOne(filter).lean();
    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found or unavailable.'
      });
    }

    const effectiveOptions = getEffectivePurchaseOptions(product);
    res.status(200).json({
      success: true,
      product: {
        ...product,
        availableQuantities: effectiveOptions,
        isStockAvailable:
          product.isActive !== false &&
          product.isStockAvailable !== false &&
          effectiveOptions.some((opt) => opt.availableStock > 0)
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Public endpoint: Validates selected pack-size options and recalculates all
 * prices, subtotals, and grand total strictly from MongoDB Product documents.
 * Never trusts prices or totals sent by the frontend.
 */
export const validateGuestCart = async (req, res, next) => {
  try {
    const { items, strict = false } = req.body;

    if (!Array.isArray(items)) {
      return res.status(400).json({
        success: false,
        message: 'Cart items array is required.'
      });
    }

    if (items.length === 0) {
      if (strict) {
        return res.status(400).json({
          success: false,
          code: 'EMPTY_CART',
          message: 'Cart is empty. Add products before ordering.',
          valid: false,
          cart: { items: [], grandTotal: 0, hasIssues: false, issues: [] }
        });
      }
      return res.status(200).json({
        success: true,
        valid: true,
        cart: {
          items: [],
          grandTotal: 0,
          hasIssues: false,
          issues: []
        }
      });
    }

    const validIds = [
      ...new Set(
        items
          .map((item) => item?.productId)
          .filter((id) => typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id))
      )
    ];

    const dbProducts = await Product.find({ _id: { $in: validIds } }).lean();
    const productsById = new Map(dbProducts.map((p) => [String(p._id), p]));

    const result = validateGuestCartItems(items, productsById);

    if (strict && result.hasIssues) {
      return res.status(400).json({
        success: false,
        code: 'STOCK_VALIDATION_FAILED',
        message: result.issues[0] || 'One or more items in your cart exceed available stock.',
        valid: false,
        issues: result.issues,
        cart: result
      });
    }

    res.status(200).json({
      success: true,
      valid: !result.hasIssues,
      cart: result
    });
  } catch (error) {
    next(error);
  }
};
