import { describe, it, expect, vi } from 'vitest';
import { validateGuestCartItems } from '../utils/pricing.js';
import { validateGuestCart } from '../controllers/productController.js';
import { addToCart, updateCartItem, removeCartItem } from '../controllers/cartController.js';
import { Product } from '../models/Product.js';
import { Cart } from '../models/Cart.js';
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

  it('calculates free Tanuku Circle delivery and caches ₹10/km outside quotes on OSRM fallback', async () => {
    const insideQuote = await calculateLogisticsQuote({ latitude: 16.754, longitude: 81.681 });
    expect(insideQuote.isInside).toBe(true);
    expect(insideQuote.logisticsCharge).toBe(0);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('routes.googleapis.com')) {
        return {
          ok: false,
          status: 403,
          json: async () => ({ error: { message: 'Permission denied' } })
        };
      }
      return {
        ok: true,
        json: async () => ({ code: 'Ok', routes: [{ distance: 6500 }] })
      };
    });

    try {
      const outsideQuote = await calculateLogisticsQuote({ latitude: 16.95, longitude: 81.78 });
      expect(outsideQuote.isInside).toBe(false);
      expect(outsideQuote.distanceKm).toBe(6.5);
      expect(outsideQuote.logisticsCharge).toBe(65);
      expect(outsideQuote.routingProvider).toBe('osrm');

      // Second call at same coordinates uses 5-min in-memory cache without re-fetching
      const callCountAfterFirst = fetchSpy.mock.calls.length;
      const cachedQuote = await calculateLogisticsQuote({ latitude: 16.95, longitude: 81.78 });
      expect(cachedQuote.logisticsCharge).toBe(65);
      expect(fetchSpy.mock.calls.length).toBe(callCountAfterFirst);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
