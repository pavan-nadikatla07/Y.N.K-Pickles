import { Product } from '../models/Product.js';
import { deductOrderStockAtomically, InventoryError } from '../utils/inventoryService.js';
import fs from 'fs';
import path from 'path';

/**
 * Parses and validates predefined purchase quantity options from JSON or array payload
 */
const parseAvailableQuantities = (raw) => {
  if (raw === undefined || raw === null || raw === '') {
    return { provided: false, options: [] };
  }

  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        provided: true,
        error: 'Invalid format for Available Purchase Quantities.'
      };
    }
  }

  if (!Array.isArray(parsed)) {
    return {
      provided: true,
      error: 'Available Purchase Quantities must be a list of pack options.'
    };
  }

  const options = [];
  const seenLabels = new Set();

  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    if (!entry || typeof entry !== 'object') {
      return {
        provided: true,
        error: `Pack option #${i + 1} is invalid.`
      };
    }

    const label = String(entry.label || '').trim();
    const price = parseFloat(entry.price);

    if (!label) {
      return {
        provided: true,
        error: `Pack option #${i + 1} requires a quantity label (e.g. 250 g, 500 g, 1 kg).`
      };
    }

    if (isNaN(price) || price <= 0) {
      return {
        provided: true,
        error: `Pack option "${label}" must have a valid price greater than 0.`
      };
    }

    const normalizedKey = label.toLowerCase();
    if (seenLabels.has(normalizedKey)) {
      return {
        provided: true,
        error: `Duplicate pack quantity "${label}" is not allowed.`
      };
    }
    seenLabels.add(normalizedKey);

    const opt = {
      label,
      price: Math.round(price * 100) / 100
    };
    if (entry.stock !== undefined && entry.stock !== null && String(entry.stock).trim() !== '') {
      const parsedPackStock = Number(entry.stock);
      if (!Number.isFinite(parsedPackStock) || parsedPackStock < 0 || !Number.isInteger(parsedPackStock)) {
        return {
          provided: true,
          error: `Pack option "${label}" stock must be a whole non-negative number of packs.`
        };
      }
      opt.stock = Math.floor(parsedPackStock);
    } else {
      opt.stock = null;
    }
    if (entry._id && /^[0-9a-fA-F]{24}$/.test(String(entry._id))) {
      opt._id = entry._id;
    }
    options.push(opt);
  }

  return { provided: true, options };
};

/**
 * Utility to generate slug from name
 */
const generateSlug = (name) => {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
};

/**
 * Get Admin Dashboard Overview Statistics
 * Strictly based on database inventory (no fake sales/orders)
 */
export const getAdminStats = async (req, res, next) => {
  try {
    const [totalProducts, activeProducts, inStockProducts, outOfStockProducts, inactiveProducts] =
      await Promise.all([
        Product.countDocuments(),
        Product.countDocuments({ isActive: true }),
        Product.countDocuments({ isActive: true, stockQuantity: { $gt: 0 } }),
        Product.countDocuments({ isActive: true, stockQuantity: { $lte: 0 } }),
        Product.countDocuments({ isActive: false })
      ]);

    res.status(200).json({
      success: true,
      stats: {
        totalProducts,
        activeProducts,
        inStockProducts,
        outOfStockProducts,
        inactiveProducts
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Get all products (with filters)
 */
export const getAllProductsAdmin = async (req, res, next) => {
  try {
    const { search, status, unit } = req.query;
    const filter = {};

    if (search && search.trim()) {
      filter.$or = [
        { name: { $regex: search.trim(), $options: 'i' } },
        { description: { $regex: search.trim(), $options: 'i' } }
      ];
    }

    if (status === 'active') filter.isActive = true;
    if (status === 'inactive') filter.isActive = false;
    if (status === 'out_of_stock') {
      filter.isActive = true;
      filter.stockQuantity = { $lte: 0 };
    }
    if (status === 'in_stock') {
      filter.isActive = true;
      filter.stockQuantity = { $gt: 0 };
    }

    if (unit && ['kg', 'g', 'piece'].includes(unit)) {
      filter.measurementUnit = unit;
    }

    let query = Product.find(filter).sort({ createdAt: -1 });
    if (req.query.limit) {
      const parsedLimit = parseInt(req.query.limit, 10);
      if (Number.isInteger(parsedLimit) && parsedLimit > 0) {
        query = query.limit(Math.min(parsedLimit, 200));
      }
    }
    const products = await query;

    res.status(200).json({
      success: true,
      count: products.length,
      products
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Get single product by ID (regardless of active status)
 */
export const getProductByIdAdmin = async (req, res, next) => {
  try {
    const { id } = req.params;
    const product = await Product.findById(id);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found.'
      });
    }

    res.status(200).json({
      success: true,
      product
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Create a new product
 */
export const createProduct = async (req, res, next) => {
  try {
    const {
      name,
      description,
      measurementUnit,
      price,
      priceBasis,
      priceBasisUnit,
      availableQuantities,
      stockQuantity,
      minPurchaseQty,
      purchaseIncrement,
      isActive
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Product name is required.' });
    }

    if (!measurementUnit || !['kg', 'g', 'piece'].includes(measurementUnit)) {
      return res.status(400).json({
        success: false,
        message: 'Valid measurement unit (kg, g, or piece) is required.'
      });
    }

    const parsedOptions = parseAvailableQuantities(availableQuantities);
    if (parsedOptions.error) {
      return res.status(400).json({ success: false, message: parsedOptions.error });
    }

    if (parsedOptions.provided && parsedOptions.options.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'At least one predefined purchase quantity option is required.'
      });
    }

    let parsedPrice = parseFloat(price);
    if ((isNaN(parsedPrice) || parsedPrice <= 0) && parsedOptions.options.length > 0) {
      parsedPrice = parsedOptions.options[0].price;
    }
    if (isNaN(parsedPrice) || parsedPrice < 0) {
      return res.status(400).json({
        success: false,
        message: 'Price must be a non-negative number.'
      });
    }

    const parsedBasis = parseFloat(priceBasis) || 1;
    if (parsedBasis <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Price basis must be greater than 0.'
      });
    }

    const parsedStock = parseFloat(stockQuantity) || 0;
    if (parsedStock < 0) {
      return res.status(400).json({
        success: false,
        message: 'Stock quantity cannot be negative.'
      });
    }

    // Handle image file or URL
    let imageUrl = req.body.imageUrl;
    if (req.file) {
      imageUrl = `/uploads/${req.file.filename}`;
    }

    if (!imageUrl) {
      return res.status(400).json({
        success: false,
        message: 'Product image is required.'
      });
    }

    // Generate unique slug
    let baseSlug = generateSlug(name);
    if (!baseSlug) baseSlug = `product-${Date.now()}`;
    let slug = baseSlug;
    let counter = 1;
    while (await Product.findOne({ slug })) {
      slug = `${baseSlug}-${counter++}`;
    }

    const defaultBasisUnit =
      parsedOptions.options.length > 0
        ? parsedOptions.options[0].label
        : measurementUnit === 'kg'
        ? '1kg'
        : measurementUnit === 'g'
        ? '100g'
        : 'piece';

    const product = new Product({
      name: name.trim(),
      slug,
      description: description ? description.trim() : '',
      imageUrl,
      measurementUnit,
      price: parsedPrice,
      priceBasis: parsedBasis,
      priceBasisUnit: priceBasisUnit || defaultBasisUnit,
      availableQuantities: parsedOptions.options,
      stockQuantity: parsedStock,
      isStockAvailable: parsedStock > 0,
      minPurchaseQty: parseFloat(minPurchaseQty) || 1,
      purchaseIncrement: parseFloat(purchaseIncrement) || 1,
      isActive: isActive === undefined ? true : String(isActive) === 'true' || isActive === true
    });

    await product.save();

    res.status(201).json({
      success: true,
      message: 'Product created successfully.',
      product
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Update existing product
 */
export const updateProduct = async (req, res, next) => {
  try {
    const { id } = req.params;
    const product = await Product.findById(id);

    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found.'
      });
    }

    const {
      name,
      description,
      measurementUnit,
      price,
      priceBasis,
      priceBasisUnit,
      availableQuantities,
      stockQuantity,
      minPurchaseQty,
      purchaseIncrement,
      isActive
    } = req.body;

    const parsedOptions = parseAvailableQuantities(availableQuantities);
    if (parsedOptions.error) {
      return res.status(400).json({ success: false, message: parsedOptions.error });
    }
    if (parsedOptions.provided && parsedOptions.options.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'At least one predefined purchase quantity option is required.'
      });
    }

    if (name && name.trim()) {
      product.name = name.trim();
      // If name changed, update slug
      const newSlug = generateSlug(name);
      if (newSlug !== product.slug) {
        let slug = newSlug;
        let counter = 1;
        while (await Product.findOne({ slug, _id: { $ne: product._id } })) {
          slug = `${newSlug}-${counter++}`;
        }
        product.slug = slug;
      }
    }

    if (description !== undefined) {
      product.description = description.trim();
    }

    if (measurementUnit && ['kg', 'g', 'piece'].includes(measurementUnit)) {
      product.measurementUnit = measurementUnit;
    }

    if (price !== undefined && price !== null && price !== '') {
      const parsedPrice = parseFloat(price);
      if (isNaN(parsedPrice) || parsedPrice < 0) {
        return res.status(400).json({ success: false, message: 'Price cannot be negative or invalid.' });
      }
      if (parsedPrice === 0) {
        return res.status(400).json({ success: false, message: 'Price must be greater than 0.' });
      }
      product.price = parsedPrice;
    }

    if (priceBasis !== undefined && priceBasis !== null && priceBasis !== '') {
      const parsedBasis = parseFloat(priceBasis);
      if (isNaN(parsedBasis) || parsedBasis <= 0) {
        return res.status(400).json({ success: false, message: 'Price basis must be > 0.' });
      }
      product.priceBasis = parsedBasis;
    }

    if (priceBasisUnit && typeof priceBasisUnit === 'string' && priceBasisUnit.trim()) {
      product.priceBasisUnit = priceBasisUnit.trim();
    }

    if (parsedOptions.provided) {
      product.availableQuantities = parsedOptions.options;
      if (price === undefined || price === null || price === '') {
        product.price = parsedOptions.options[0].price;
        product.priceBasis = 1;
        product.priceBasisUnit = parsedOptions.options[0].label;
      }
    }

    if (stockQuantity !== undefined && stockQuantity !== null && stockQuantity !== '') {
      const parsedStock = parseFloat(stockQuantity);
      if (isNaN(parsedStock) || parsedStock < 0) {
        return res.status(400).json({ success: false, message: 'Stock cannot be negative.' });
      }
      product.stockQuantity = parsedStock;
      product.isStockAvailable = parsedStock > 0;
    }

    if (minPurchaseQty !== undefined && minPurchaseQty !== null && minPurchaseQty !== '') {
      product.minPurchaseQty = Math.max(1, parseFloat(minPurchaseQty) || 1);
    }

    if (purchaseIncrement !== undefined && purchaseIncrement !== null && purchaseIncrement !== '') {
      product.purchaseIncrement = Math.max(1, parseFloat(purchaseIncrement) || 1);
    }

    if (isActive !== undefined) {
      product.isActive = String(isActive) === 'true' || isActive === true;
    }

    // If new image uploaded
    if (req.file) {
      // Optional: clean up old local image file if inside uploads/
      if (product.imageUrl && product.imageUrl.startsWith('/uploads/')) {
        const oldPath = path.resolve(process.cwd(), product.imageUrl.replace(/^\//, ''));
        if (fs.existsSync(oldPath)) {
          try {
            fs.unlinkSync(oldPath);
          } catch (e) {
            console.warn('Could not delete old image file:', e.message);
          }
        }
      }
      product.imageUrl = `/uploads/${req.file.filename}`;
    } else if (req.body.imageUrl) {
      product.imageUrl = req.body.imageUrl;
    }

    await product.save();

    res.status(200).json({
      success: true,
      message: 'Product updated successfully.',
      product
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Update product price or pack-size prices directly (atomic operation)
 */
export const updateProductPrice = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { price, priceBasis, priceBasisUnit, availableQuantities } = req.body;

    const product = await Product.findById(id);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found.'
      });
    }

    if (availableQuantities !== undefined) {
      const parsedOptions = parseAvailableQuantities(availableQuantities);
      if (parsedOptions.error) {
        return res.status(400).json({ success: false, message: parsedOptions.error });
      }
      if (!parsedOptions.options || parsedOptions.options.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'At least one pack price option is required.'
        });
      }
      product.availableQuantities = parsedOptions.options.map((opt) => {
        if (opt.stock !== null && opt.stock !== undefined) return opt;
        const existing = (product.availableQuantities || []).find(
          (prev) =>
            (opt._id && String(prev._id) === String(opt._id)) ||
            String(prev.label || '').trim().toLowerCase() === opt.label.toLowerCase()
        );
        return {
          ...opt,
          stock: existing && existing.stock !== undefined ? existing.stock : null
        };
      });
      product.price = parsedOptions.options[0].price;
      product.priceBasis = 1;
      product.priceBasisUnit = parsedOptions.options[0].label;

      await product.save();

      return res.status(200).json({
        success: true,
        message: `Pack prices for "${product.name}" updated in MongoDB.`,
        product
      });
    }

    if (price === undefined || price === null || price === '') {
      return res.status(400).json({ success: false, message: 'Price is required.' });
    }

    const parsedPrice = parseFloat(price);
    if (isNaN(parsedPrice) || parsedPrice < 0) {
      return res.status(400).json({ success: false, message: 'Price cannot be negative or invalid.' });
    }
    if (parsedPrice === 0) {
      return res.status(400).json({ success: false, message: 'Price must be greater than 0.' });
    }

    product.price = parsedPrice;

    if (priceBasis !== undefined && priceBasis !== null && priceBasis !== '') {
      const parsedBasis = parseFloat(priceBasis);
      if (isNaN(parsedBasis) || parsedBasis <= 0) {
        return res.status(400).json({ success: false, message: 'Price basis must be greater than 0.' });
      }
      product.priceBasis = parsedBasis;
    }

    if (priceBasisUnit && typeof priceBasisUnit === 'string' && priceBasisUnit.trim()) {
      product.priceBasisUnit = priceBasisUnit.trim();
    }

    if (Array.isArray(product.availableQuantities) && product.availableQuantities.length === 1) {
      product.availableQuantities[0].price = parsedPrice;
      if (priceBasisUnit && typeof priceBasisUnit === 'string' && priceBasisUnit.trim()) {
        product.availableQuantities[0].label = priceBasisUnit.trim();
      }
    }

    await product.save();

    res.status(200).json({
      success: true,
      message: `Price for "${product.name}" updated to ₹${product.price} per ${product.priceBasisUnit || product.measurementUnit}.`,
      product
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Update product stock quantity and/or per-pack-size stock counts directly
 */
export const updateStock = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { stockQuantity, packStocks } = req.body;

    const product = await Product.findById(id);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found.'
      });
    }

    if (Array.isArray(packStocks) && packStocks.length > 0) {
      for (const ps of packStocks) {
        if (!ps || typeof ps !== 'object') {
          return res.status(400).json({
            success: false,
            message: 'Invalid pack stock payload.'
          });
        }

        const rawVal = ps.stock;
        const isUnset = rawVal === null || rawVal === undefined || String(rawVal).trim() === '';
        let parsedVal = null;
        if (!isUnset) {
          const num = Number(rawVal);
          if (!Number.isFinite(num) || num < 0 || !Number.isInteger(num)) {
            return res.status(400).json({
              success: false,
              message: `Pack stock for "${ps.label || ps.packSizeId || 'option'}" must be a non-negative whole number.`
            });
          }
          parsedVal = Math.floor(num);
        }

        const targetId = String(ps.packSizeId || ps._id || '').trim();
        const targetLabel = String(ps.label || '').trim().toLowerCase();
        const matched = (product.availableQuantities || []).find(
          (opt) =>
            (targetId && String(opt._id) === targetId) ||
            (targetLabel && String(opt.label || '').trim().toLowerCase() === targetLabel)
        );

        if (!matched) {
          return res.status(400).json({
            success: false,
            message: `Pack size option "${ps.label || targetId}" was not found on "${product.name}".`
          });
        }

        matched.stock = parsedVal;
      }
    }

    if (stockQuantity !== undefined && stockQuantity !== null && stockQuantity !== '') {
      const parsedStock = parseFloat(stockQuantity);
      if (isNaN(parsedStock) || parsedStock < 0) {
        return res.status(400).json({
          success: false,
          message: 'Valid non-negative stock quantity is required.'
        });
      }
      product.stockQuantity = parsedStock;

      // If caller explicitly sets legacy stockQuantity=0 without passing packStocks on a pack-tracked product,
      // zero out all pack stocks as well so setting stock to 0 works uniformly everywhere.
      if (
        !Array.isArray(packStocks) &&
        parsedStock === 0 &&
        Array.isArray(product.availableQuantities)
      ) {
        for (const opt of product.availableQuantities) {
          if (opt.stock !== null && opt.stock !== undefined) {
            opt.stock = 0;
          }
        }
      }
    }

    if (stockQuantity === undefined && (!Array.isArray(packStocks) || packStocks.length === 0)) {
      return res.status(400).json({
        success: false,
        message: 'Valid non-negative stock quantity or packStocks array is required.'
      });
    }

    await product.save();

    res.status(200).json({
      success: true,
      message: `Stock updated for "${product.name}".`,
      product
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Atomically deduct inventory at the verified WhatsApp order-acceptance stage.
 * Prevents overselling on concurrent confirmations and prevents duplicate deductions.
 */
export const deductStockForAcceptedOrder = async (req, res, next) => {
  try {
    const { orderReference, items, notes } = req.body;
    const result = await deductOrderStockAtomically({
      orderReference,
      items,
      adminId: req.user?._id || null,
      notes
    });
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof InventoryError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        message: err.message,
        details: err.details
      });
    }
    next(err);
  }
};

/**
 * Admin: Delete product with safety confirmation
 */
export const deleteProduct = async (req, res, next) => {
  try {
    const { id } = req.params;
    const product = await Product.findById(id);

    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found.'
      });
    }

    // Clean up local uploaded image if exists
    if (product.imageUrl && product.imageUrl.startsWith('/uploads/')) {
      const imgPath = path.resolve(process.cwd(), product.imageUrl.replace(/^\//, ''));
      if (fs.existsSync(imgPath)) {
        try {
          fs.unlinkSync(imgPath);
        } catch (e) {
          console.warn('Could not remove product image file:', e.message);
        }
      }
    }

    await Product.findByIdAndDelete(id);

    res.status(200).json({
      success: true,
      message: 'Product deleted successfully.'
    });
  } catch (error) {
    next(error);
  }
};
