import { Cart } from '../models/Cart.js';
import { Product } from '../models/Product.js';
import {
  calculateCartDetails,
  getEffectivePurchaseOptions,
  parsePackAmountInProductUnit
} from '../utils/pricing.js';

/**
 * Get customer cart with authoritative price and stock calculations
 */
export const getCart = async (req, res, next) => {
  try {
    let cart = await Cart.findOne({ customer: req.user._id }).populate('items.product');

    if (!cart) {
      cart = await Cart.create({ customer: req.user._id, items: [] });
    }

    // Filter out null products (in case product was deleted)
    const validItems = cart.items.filter((item) => Boolean(item.product));
    if (validItems.length !== cart.items.length) {
      cart.items = validItems;
      await cart.save();
    }

    const cartCalculation = calculateCartDetails(cart.items);

    res.status(200).json({
      success: true,
      cart: {
        id: cart._id,
        items: cartCalculation.items,
        grandTotal: cartCalculation.grandTotal,
        hasIssues: cartCalculation.hasIssues,
        issues: cartCalculation.issues
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Add or increment item in customer cart.
 * Uniquely identifies items by (productId, packSizeId) so different pack sizes
 * of the same pickle remain separate cart entries.
 */
export const addToCart = async (req, res, next) => {
  try {
    const {
      productId,
      packSizeId,
      optionId,
      numberOfPacks,
      packs,
      quantity
    } = req.body;

    if (!productId) {
      return res.status(400).json({ success: false, message: 'Product ID is required.' });
    }

    const product = await Product.findById(productId);
    if (!product || !product.isActive) {
      return res.status(404).json({
        success: false,
        message: 'Product is unavailable.'
      });
    }

    if (product.stockQuantity <= 0) {
      return res.status(400).json({
        success: false,
        message: `"${product.name}" is currently out of stock.`
      });
    }

    const options = getEffectivePurchaseOptions(product);
    const requestedPackId = String(packSizeId || optionId || '').trim();
    const matchedOption = requestedPackId
      ? options.find((opt) => opt.packSizeId === requestedPackId)
      : options[0] || null;

    if (requestedPackId && !matchedOption) {
      return res.status(400).json({
        success: false,
        message: 'Selected pack size is invalid or no longer available.'
      });
    }

    const resolvedPackId = matchedOption ? matchedOption.packSizeId : 'default';
    const resolvedPackSize = matchedOption ? matchedOption.label : product.priceBasisUnit || '';

    const rawPacks = numberOfPacks ?? packs;
    const packsToAdd =
      rawPacks !== undefined ? Math.floor(Number(rawPacks)) : Math.max(1, Math.floor(Number(quantity) || 1));
    if (!Number.isInteger(packsToAdd) || packsToAdd < 1) {
      return res.status(400).json({ success: false, message: 'Valid number of packs (>= 1) is required.' });
    }

    const unitAmount = parsePackAmountInProductUnit(resolvedPackSize, product.measurementUnit);
    const qtyToAdd =
      quantity !== undefined && rawPacks === undefined
        ? parseFloat(quantity)
        : unitAmount !== null
        ? Math.round(unitAmount * packsToAdd * 1000) / 1000
        : packsToAdd;

    if (isNaN(qtyToAdd) || qtyToAdd <= 0) {
      return res.status(400).json({ success: false, message: 'Valid quantity is required.' });
    }

    let cart = await Cart.findOne({ customer: req.user._id });
    if (!cart) {
      cart = new Cart({ customer: req.user._id, items: [] });
    }

    // Match by BOTH product AND packSizeId so different pack sizes remain separate items
    const existingIndex = cart.items.findIndex(
      (item) =>
        item.product.toString() === productId.toString() &&
        String(item.packSizeId || 'default') === resolvedPackId
    );

    let newTotalQty = qtyToAdd;
    let newTotalPacks = packsToAdd;
    if (existingIndex > -1) {
      newTotalQty = Math.round((cart.items[existingIndex].quantity + qtyToAdd) * 1000) / 1000;
      newTotalPacks = (cart.items[existingIndex].numberOfPacks || 1) + packsToAdd;
      if (newTotalQty > product.stockQuantity) {
        return res.status(400).json({
          success: false,
          message: `Cannot add more. Available stock for "${product.name}" is ${product.stockQuantity} ${product.measurementUnit}.`
        });
      }
      cart.items[existingIndex].quantity = newTotalQty;
      cart.items[existingIndex].numberOfPacks = newTotalPacks;
      cart.items[existingIndex].packSize = resolvedPackSize;
    } else {
      if (newTotalQty > product.stockQuantity) {
        return res.status(400).json({
          success: false,
          message: `Requested quantity exceeds available stock of ${product.stockQuantity} ${product.measurementUnit}.`
        });
      }
      cart.items.push({
        product: productId,
        packSizeId: resolvedPackId,
        packSize: resolvedPackSize,
        numberOfPacks: newTotalPacks,
        quantity: newTotalQty
      });
    }

    await cart.save();
    await cart.populate('items.product');

    const cartCalculation = calculateCartDetails(cart.items);

    res.status(200).json({
      success: true,
      message: `Added ${product.name} (${resolvedPackSize}) to cart.`,
      cart: {
        id: cart._id,
        items: cartCalculation.items,
        grandTotal: cartCalculation.grandTotal,
        hasIssues: cartCalculation.hasIssues,
        issues: cartCalculation.issues
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update quantity / pack count of a specific (productId, packSizeId) item in cart
 */
export const updateCartItem = async (req, res, next) => {
  try {
    const { productId, packSizeId, optionId, numberOfPacks, packs, quantity } = req.body;

    if (!productId) {
      return res.status(400).json({ success: false, message: 'Product ID is required.' });
    }

    let cart = await Cart.findOne({ customer: req.user._id });
    if (!cart) {
      return res.status(404).json({ success: false, message: 'Cart not found.' });
    }

    const targetPackId = packSizeId || optionId ? String(packSizeId || optionId).trim() : null;
    const existingIndex = cart.items.findIndex((item) => {
      const sameProduct = item.product.toString() === productId.toString();
      if (!sameProduct) return false;
      return targetPackId ? String(item.packSizeId || 'default') === targetPackId : true;
    });

    if (existingIndex === -1) {
      return res.status(404).json({ success: false, message: 'Product not in cart.' });
    }

    const rawPacks = numberOfPacks ?? packs;
    const product = await Product.findById(productId);

    if (rawPacks !== undefined) {
      const parsedPacks = Math.floor(Number(rawPacks));
      if (!Number.isInteger(parsedPacks) || parsedPacks < 1) {
        return res.status(400).json({
          success: false,
          message: 'Number of packs must be at least 1.'
        });
      }
      if (!product || !product.isActive) {
        return res.status(400).json({
          success: false,
          message: 'Product is no longer active.'
        });
      }
      const unitAmt = parsePackAmountInProductUnit(
        cart.items[existingIndex].packSize,
        product.measurementUnit
      );
      const newQty = unitAmt !== null ? Math.round(unitAmt * parsedPacks * 1000) / 1000 : parsedPacks;
      if (newQty > product.stockQuantity) {
        return res.status(400).json({
          success: false,
          message: `Cannot exceed available stock of ${product.stockQuantity} ${product.measurementUnit}.`
        });
      }
      cart.items[existingIndex].numberOfPacks = parsedPacks;
      cart.items[existingIndex].quantity = newQty;
    } else {
      const newQty = parseFloat(quantity);
      if (isNaN(newQty) || newQty < 0) {
        return res.status(400).json({ success: false, message: 'Valid quantity is required.' });
      }
      if (newQty === 0) {
        cart.items.splice(existingIndex, 1);
      } else {
        if (!product || !product.isActive) {
          return res.status(400).json({
            success: false,
            message: 'Product is no longer active.'
          });
        }
        if (newQty > product.stockQuantity) {
          return res.status(400).json({
            success: false,
            message: `Cannot exceed available stock of ${product.stockQuantity} ${product.measurementUnit}.`
          });
        }
        cart.items[existingIndex].quantity = newQty;
      }
    }

    await cart.save();
    await cart.populate('items.product');

    const cartCalculation = calculateCartDetails(cart.items);

    res.status(200).json({
      success: true,
      cart: {
        id: cart._id,
        items: cartCalculation.items,
        grandTotal: cartCalculation.grandTotal,
        hasIssues: cartCalculation.hasIssues,
        issues: cartCalculation.issues
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Remove a specific (productId, packSizeId) item from the cart
 */
export const removeCartItem = async (req, res, next) => {
  try {
    const { productId } = req.params;
    const packSizeId = req.query?.packSizeId || req.body?.packSizeId;

    let cart = await Cart.findOne({ customer: req.user._id });
    if (!cart) {
      return res.status(404).json({ success: false, message: 'Cart not found.' });
    }

    cart.items = cart.items.filter((item) => {
      const sameProduct = item.product.toString() === productId.toString();
      if (!sameProduct) return true;
      if (packSizeId) {
        return String(item.packSizeId || 'default') !== String(packSizeId);
      }
      return false;
    });

    await cart.save();
    await cart.populate('items.product');

    const cartCalculation = calculateCartDetails(cart.items);

    res.status(200).json({
      success: true,
      message: 'Item removed from cart.',
      cart: {
        id: cart._id,
        items: cartCalculation.items,
        grandTotal: cartCalculation.grandTotal,
        hasIssues: cartCalculation.hasIssues,
        issues: cartCalculation.issues
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Clear all items from cart
 */
export const clearCart = async (req, res, next) => {
  try {
    let cart = await Cart.findOne({ customer: req.user._id });
    if (cart) {
      cart.items = [];
      await cart.save();
    }
    res.status(200).json({
      success: true,
      message: 'Cart cleared.',
      cart: {
        items: [],
        grandTotal: 0,
        hasIssues: false,
        issues: []
      }
    });
  } catch (error) {
    next(error);
  }
};
