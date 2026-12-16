import { describe, it, expect, vi, afterEach } from 'vitest';
import { validateGuestCartItems, getEffectivePurchaseOptions } from '../utils/pricing.js';
import { validateGuestCart } from '../controllers/productController.js';
import { addToCart, updateCartItem, removeCartItem } from '../controllers/cartController.js';
import { deductOrderStockAtomically, InventoryError } from '../utils/inventoryService.js';
import { Product } from '../models/Product.js';
import { Cart } from '../models/Cart.js';
import { StockDeduction } from '../models/StockDeduction.js';
import { normalizePhone } from '../validators/phoneValidator.js';
import { calculateLogisticsQuote } from '../utils/logisticsService.js';

describe('Backend Pack-Size Validation, Separate Cart Entries & Tamper Protection', () => {
  const mangoDbProduct = {
    _id: '650000000000000000000001',
    name: 'Mango Pickle',
    slug: 'mango-pickle',
    imageUrl: 'https://example.com/mango.jpg',
    measurementUnit: 'kg',
    price: 80,
    priceBasis: 1,
    priceBasisUnit: '100 g',
    availableQuantities: [
      { _id: '650000000000000000000011', label: '100 g', price: 80 },
      { _id: '650000000000000000000012', label: '500 g', price: 150 },
      { _id: '650000000000000000000013', label: '1 kg', price: 280 }
    ],
    stockQuantity: 5,
    isActive: true,
    isStockAvailable: true
  };

  it('preserves separate 100 g and 500 g entries for the same pickle and recalculates trusted DB prices', () => {
    const map = new Map([[mangoDbProduct._id, mangoDbProduct]]);
    const result = validateGuestCartItems(
      [
        {
          productId: mangoDbProduct._id,
          packSizeId: '650000000000000000000011',
          packSize: '100 g',
          pricePerPack: 1, // tampered price ignored
          numberOfPacks: 2
        },
        {
          productId: mangoDbProduct._id,
          packSizeId: '650000000000000000000012',
          packSize: '500 g',
          pricePerPack: 1, // tampered price ignored
          numberOfPacks: 2
        }
      ],
      map
    );

    expect(result.hasIssues).toBe(false);
    expect(result.items).toHaveLength(2);
    expect(result.items[0].packSizeId).toBe('650000000000000000000011');
    expect(result.items[0].pricePerPack).toBe(80);
    expect(result.items[0].subtotal).toBe(160);
    expect(result.items[1].packSizeId).toBe('650000000000000000000012');
    expect(result.items[1].pricePerPack).toBe(150);
    expect(result.items[1].subtotal).toBe(300);
    expect(result.grandTotal).toBe(460);
  });

  it('rejects manipulated/non-existent pack options and unavailable products', () => {
    const map = new Map([[mangoDbProduct._id, mangoDbProduct]]);
    const result = validateGuestCartItems(
      [
        {
          productId: mangoDbProduct._id,
          packSizeId: 'tampered-opt',
          packSize: '10 kg',
          numberOfPacks: 1
        },
        {
          productId: '650000000000000000000099',
          packSizeId: 'opt-1',
          packSize: '1 kg',
          numberOfPacks: 1,
          productName: 'Deleted Pickle'
        }
      ],
      map
    );

    expect(result.hasIssues).toBe(true);
    expect(result.issues.length).toBeGreaterThanOrEqual(2);
    expect(result.grandTotal).toBe(0);
  });

  it('detects aggregate stock exceedance across multiple pack sizes of the same product', () => {
    const map = new Map([[mangoDbProduct._id, mangoDbProduct]]); // stock = 5 kg
    const result = validateGuestCartItems(
      [
        {
          productId: mangoDbProduct._id,
          packSizeId: '650000000000000000000013', // 1 kg * 4 = 4 kg
          numberOfPacks: 4
        },
        {
          productId: mangoDbProduct._id,
          packSizeId: '650000000000000000000012', // 500 g * 4 = 2 kg -> total 6 kg > 5 kg
          numberOfPacks: 4
        }
      ],
      map
    );

    expect(result.hasIssues).toBe(true);
    expect(result.issues[0]).toContain('exceeds available stock');
  });

  it('validateGuestCart controller queries Product model and preserves separate pack entries', async () => {
    const leanMock = vi.fn().mockResolvedValue([mangoDbProduct]);
    const findSpy = vi.spyOn(Product, 'find').mockReturnValue({ lean: leanMock });

    const req = {
      body: {
        items: [
          {
            productId: mangoDbProduct._id,
            packSizeId: '650000000000000000000011',
            numberOfPacks: 2
          },
          {
            productId: mangoDbProduct._id,
            packSizeId: '650000000000000000000012',
            numberOfPacks: 2
          }
        ]
      }
    };
    const res = {
      statusCode: 200,
      payload: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.payload = data;
        return this;
      }
    };

    await validateGuestCart(req, res, (err) => {
      throw err;
    });

    expect(res.statusCode).toBe(200);
    expect(res.payload.valid).toBe(true);
    expect(res.payload.cart.items).toHaveLength(2);
    expect(res.payload.cart.grandTotal).toBe(460);

    findSpy.mockRestore();
  });

  it('backend cartController addToCart, updateCartItem, and removeCartItem preserve separate packSizeId entries', async () => {
    const mockCartDoc = {
      _id: 'cart-1',
      items: [],
      save: vi.fn().mockResolvedValue(true),
      populate: vi.fn(async function () {
        this.items = this.items.map((item) => ({ ...item, product: mangoDbProduct }));
        return this;
      })
    };

    const prodByIdSpy = vi.spyOn(Product, 'findById').mockResolvedValue(mangoDbProduct);
    const cartFindOneSpy = vi.spyOn(Cart, 'findOne').mockResolvedValue(mockCartDoc);

    const makeRes = () => ({
      statusCode: 200,
      payload: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.payload = data;
        return this;
      }
    });

    // Add 100 g (2 packs)
    const res1 = makeRes();
    await addToCart(
      {
        user: { _id: 'user-1' },
        body: {
          productId: mangoDbProduct._id,
          packSizeId: '650000000000000000000011',
          numberOfPacks: 2
        }
      },
      res1,
      (e) => {
        throw e;
      }
    );
    expect(res1.statusCode).toBe(200);
    expect(mockCartDoc.items).toHaveLength(1);

    // Strip populated product before next findOne call
    mockCartDoc.items = mockCartDoc.items.map((it) => ({ ...it, product: mangoDbProduct._id }));

    // Add 500 g (2 packs) -> MUST create a second entry!
    const res2 = makeRes();
    await addToCart(
      {
        user: { _id: 'user-1' },
        body: {
          productId: mangoDbProduct._id,
          packSizeId: '650000000000000000000012',
          numberOfPacks: 2
        }
      },
      res2,
      (e) => {
        throw e;
      }
    );
    expect(res2.statusCode).toBe(200);
    expect(res2.payload.cart.items).toHaveLength(2);
    expect(res2.payload.cart.grandTotal).toBe(460);

    // Update 100 g pack count independently to 3
    mockCartDoc.items = mockCartDoc.items.map((it) => ({ ...it, product: mangoDbProduct._id }));
    const res3 = makeRes();
    await updateCartItem(
      {
        user: { _id: 'user-1' },
        body: {
          productId: mangoDbProduct._id,
          packSizeId: '650000000000000000000011',
          numberOfPacks: 3
        }
      },
      res3,
      (e) => {
        throw e;
      }
    );
    expect(res3.statusCode).toBe(200);
    expect(res3.payload.cart.items[0].numberOfPacks).toBe(3);
    expect(res3.payload.cart.items[1].numberOfPacks).toBe(2);
    expect(res3.payload.cart.grandTotal).toBe(540);

    // Remove 100 g only -> 500 g stays
    mockCartDoc.items = mockCartDoc.items.map((it) => ({ ...it, product: mangoDbProduct._id }));
    const res4 = makeRes();
    await removeCartItem(
      {
        user: { _id: 'user-1' },
        params: { productId: mangoDbProduct._id },
        query: { packSizeId: '650000000000000000000011' }
      },
      res4,
      (e) => {
        throw e;
      }
    );
    expect(res4.statusCode).toBe(200);
    expect(res4.payload.cart.items).toHaveLength(1);
    expect(res4.payload.cart.items[0].packSizeId).toBe('650000000000000000000012');
    expect(res4.payload.cart.grandTotal).toBe(300);

    prodByIdSpy.mockRestore();
    cartFindOneSpy.mockRestore();
  });

  it('normalizes WhatsApp numbers cleanly without leading zeros or formatting chars', () => {
    expect(normalizePhone('7989057316')).toBe('917989057316');
    expect(normalizePhone('07989057316')).toBe('917989057316');
    expect(normalizePhone('0091 79890-57316')).toBe('917989057316');
    expect(normalizePhone('0000000000')).toBeNull();
  });

  it('returns free Tanuku Circle delivery inside and store-communicated policy outside without ₹10/km charges', async () => {
    const insideQuote = await calculateLogisticsQuote({ latitude: 16.754, longitude: 81.681 });
    expect(insideQuote.isInside).toBe(true);
    expect(insideQuote.logisticsCharge).toBe(0);
    expect(insideQuote.deliveryStatus).toBe('FREE_DELIVERY');
    expect(insideQuote.displayLabel).toBe('FREE DELIVERY');

    const outsideQuote = await calculateLogisticsQuote({ latitude: 16.95, longitude: 81.78 });
    expect(outsideQuote.isInside).toBe(false);
    expect(outsideQuote.logisticsCharge).toBeNull();
    expect(outsideQuote.ratePerKm).toBeUndefined();
    expect(outsideQuote.deliveryStatus).toBe('OUTSIDE_CIRCLE');
    expect(outsideQuote.displayLabel).toBe('To be communicated by the store');
    expect(outsideQuote.explanation).toContain(
      'Additional delivery charges may apply for deliveries outside Tanuku'
    );
  });

  describe('Strict Pack-Size Stock Validation, Concurrency & Idempotency', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const packStockedMango = {
      _id: '650000000000000000000099',
      name: 'Pack-Stocked Mango Pickle',
      slug: 'pack-stocked-mango',
      imageUrl: 'https://example.com/mango.jpg',
      measurementUnit: 'kg',
      price: 120,
      priceBasis: 1,
      priceBasisUnit: '250 g',
      availableQuantities: [
        { _id: '650000000000000000000101', label: '250 g', price: 120, stock: 10 },
        { _id: '650000000000000000000102', label: '500 g', price: 220, stock: 5 },
        { _id: '650000000000000000000103', label: '1 kg', price: 420, stock: 3 },
        { _id: '650000000000000000000104', label: '100 g', price: 60, stock: 0 }
      ],
      stockQuantity: 18,
      isActive: true,
      isStockAvailable: true
    };

    it('enforces independent pack-size stock (stock 10->5 allowed, stock 5->5 allowed, 5->6 blocked, stock 0 blocked)', async () => {
      const prodMap = new Map([[packStockedMango._id, packStockedMango]]);

      // Order 5 packs of 250g (stock 10) + 5 packs of 500g (stock 5) + 3 packs of 1kg (stock 3) -> ALL ALLOWED
      const validResult = validateGuestCartItems(
        [
          { productId: packStockedMango._id, packSizeId: '650000000000000000000101', numberOfPacks: 5 },
          { productId: packStockedMango._id, packSizeId: '650000000000000000000102', numberOfPacks: 5 },
          { productId: packStockedMango._id, packSizeId: '650000000000000000000103', numberOfPacks: 3 }
        ],
        prodMap
      );
      expect(validResult.hasIssues).toBe(false);
      expect(validResult.items[0].availableStock).toBe(10);
      expect(validResult.items[1].availableStock).toBe(5);
      expect(validResult.items[2].availableStock).toBe(3);

      // 6 packs of 500g (stock 5) -> BLOCKED even though 250g has 10 packs
      const findSpy = vi.spyOn(Product, 'find').mockReturnValue({
        lean: async () => [packStockedMango]
      });

      const makeRes = () => ({
        statusCode: 200,
        payload: null,
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(data) {
          this.payload = data;
          return this;
        }
      });

      const exceedRes = makeRes();
      await validateGuestCart(
        {
          body: {
            strict: true,
            items: [
              {
                productId: packStockedMango._id,
                packSizeId: '650000000000000000000102',
                numberOfPacks: 6
              }
            ]
          }
        },
        exceedRes,
        (e) => {
          throw e;
        }
      );
      expect(exceedRes.statusCode).toBe(400);
      expect(exceedRes.payload.success).toBe(false);
      expect(exceedRes.payload.code).toBe('STOCK_VALIDATION_FAILED');
      expect(exceedRes.payload.message).toContain('Only 5 packs are available');

      // Stock 0 pack option (100 g) -> BLOCKED with 400 in strict checkout mode
      const zeroRes = makeRes();
      await validateGuestCart(
        {
          body: {
            strict: true,
            items: [
              {
                productId: packStockedMango._id,
                packSizeId: '650000000000000000000104',
                numberOfPacks: 1
              }
            ]
          }
        },
        zeroRes,
        (e) => {
          throw e;
        }
      );
      expect(zeroRes.statusCode).toBe(400);
      expect(zeroRes.payload.message).toContain('out of stock');

      findSpy.mockRestore();
    });

    it('prevents concurrent overselling atomically when two requests ask for 4 packs out of 5, and blocks duplicate order references', async () => {
      // Simulate single-document atomic conditional state in MongoDB
      const liveDbProduct = structuredClone(packStockedMango); // 500g stock = 5
      const deductionRefs = new Set();

      vi.spyOn(StockDeduction, 'create').mockImplementation(async (doc) => {
        if (deductionRefs.has(doc.orderReference)) {
          const dupErr = new Error('Duplicate key');
          dupErr.code = 11000;
          throw dupErr;
        }
        deductionRefs.add(doc.orderReference);
        return doc;
      });
      vi.spyOn(StockDeduction, 'updateOne').mockResolvedValue({ acknowledged: true });
      vi.spyOn(StockDeduction, 'deleteOne').mockImplementation(async ({ orderReference }) => {
        deductionRefs.delete(orderReference);
        return { deletedCount: 1 };
      });

      vi.spyOn(Product, 'findById').mockImplementation(async () => structuredClone(liveDbProduct));
      vi.spyOn(Product, 'updateOne').mockResolvedValue({ acknowledged: true });
      vi.spyOn(Product, 'findOneAndUpdate').mockImplementation(async (filter, update) => {
        // Simulates MongoDB document lock + conditional `$elemMatch: { _id, stock: { $gte } }` and rollback `$inc`
        const elem = filter?.availableQuantities?.$elemMatch;
        const directOptId = filter?.['availableQuantities._id'];
        if (elem) {
          const opt = liveDbProduct.availableQuantities.find(
            (o) => String(o._id) === String(elem._id)
          );
          const minRequired = elem.stock?.$gte ?? 0;
          if (!opt || opt.stock < minRequired) {
            return null;
          }
          const delta = update?.$inc?.['availableQuantities.$.stock'] || 0;
          opt.stock += delta;
          liveDbProduct.stockQuantity += update?.$inc?.stockQuantity || 0;
          return structuredClone(liveDbProduct);
        }
        if (directOptId) {
          const opt = liveDbProduct.availableQuantities.find(
            (o) => String(o._id) === String(directOptId)
          );
          if (!opt) return null;
          const delta = update?.$inc?.['availableQuantities.$.stock'] || 0;
          opt.stock += delta;
          liveDbProduct.stockQuantity += update?.$inc?.stockQuantity || 0;
          return structuredClone(liveDbProduct);
        }
        return null;
      });

      // Concurrent race: Customer A & Customer B simultaneously request 4 packs each when stock is 5
      const [outcomeA, outcomeB] = await Promise.allSettled([
        deductOrderStockAtomically({
          orderReference: 'WA-RACE-1',
          items: [
            { productId: packStockedMango._id, packSizeId: '650000000000000000000102', numberOfPacks: 4 }
          ]
        }),
        deductOrderStockAtomically({
          orderReference: 'WA-RACE-2',
          items: [
            { productId: packStockedMango._id, packSizeId: '650000000000000000000102', numberOfPacks: 4 }
          ]
        })
      ]);

      const fulfilled = [outcomeA, outcomeB].filter((r) => r.status === 'fulfilled');
      const rejected = [outcomeA, outcomeB].filter((r) => r.status === 'rejected');

      // Strictly ONLY ONE succeeds; second is rejected; remaining stock is 1 (never negative!)
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(InventoryError);
      expect(rejected[0].reason.statusCode).toBe(400);
      expect(rejected[0].reason.code).toBe('INSUFFICIENT_STOCK');
      expect(rejected[0].reason.message).toContain('only 1 remaining');

      const remaining500gStock = liveDbProduct.availableQuantities.find(
        (o) => o._id === '650000000000000000000102'
      ).stock;
      expect(remaining500gStock).toBe(1);
      // Independent pack size (250g) stays completely untouched at 10
      const remaining250gStock = liveDbProduct.availableQuantities.find(
        (o) => o._id === '650000000000000000000101'
      ).stock;
      expect(remaining250gStock).toBe(10);

      // Duplicate order reference MUST fail with 409 and never deduct again
      const wonRef = fulfilled[0].value.orderReference;
      await expect(
        deductOrderStockAtomically({
          orderReference: wonRef,
          items: [
            { productId: packStockedMango._id, packSizeId: '650000000000000000000102', numberOfPacks: 1 }
          ]
        })
      ).rejects.toMatchObject({ statusCode: 409, code: 'DUPLICATE_DEDUCTION' });
      expect(
        liveDbProduct.availableQuantities.find((o) => o._id === '650000000000000000000102').stock
      ).toBe(1);

      // Multi-item batch rollback: Item 1 (1 pack of 250g) + Item 2 (5 packs of 1kg, only 3 available)
      // Item 1 MUST be rolled back back to 10 when Item 2 fails!
      await expect(
        deductOrderStockAtomically({
          orderReference: 'WA-ROLLBACK-1',
          items: [
            { productId: packStockedMango._id, packSizeId: '650000000000000000000101', numberOfPacks: 1 },
            { productId: packStockedMango._id, packSizeId: '650000000000000000000103', numberOfPacks: 5 }
          ]
        })
      ).rejects.toMatchObject({ statusCode: 400, code: 'INSUFFICIENT_STOCK' });
      expect(
        liveDbProduct.availableQuantities.find((o) => o._id === '650000000000000000000101').stock
      ).toBe(10);
      expect(getEffectivePurchaseOptions(liveDbProduct).find((o) => o.label === '500 g').availableStock).toBe(1);
    });
  });
});
