// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import {
  calculateItemSubtotal,
  formatUnit,
  formatPriceBasisLabel
} from '../utils/pricing.js';
import {
  buildWhatsAppOrderMessage,
  createWhatsAppUrl,
  normalizeWhatsAppNumber
} from '../utils/whatsapp.js';
import { reverseGeocodeCoordinates } from '../utils/googleMapsLoader.js';
import {
  GUEST_CART_STORAGE_KEY,
  getEffectivePurchaseOptions,
  getRemainingAddablePacks,
  getMaxPacksForCartEntry,
  parsePackAmountInProductUnit,
  buildCartState,
  loadGuestCartFromStorage,
  saveGuestCartToStorage,
  isValidCustomerPhone
} from '../utils/cart.js';

describe('Pricing & Currency Calculations', () => {
  it('calculates kg unit subtotal correctly', () => {
    const product = { price: 320, priceBasis: 1, measurementUnit: 'kg' };
    expect(calculateItemSubtotal(product, 2)).toBe(640);
  });

  it('calculates grams unit subtotal with price basis accurately', () => {
    const product = { price: 35, priceBasis: 100, measurementUnit: 'g' };
    expect(calculateItemSubtotal(product, 500)).toBe(175);
  });

  it('formats units and price basis labels clearly', () => {
    expect(formatUnit(1, 'kg')).toBe('1 kg');
    expect(formatUnit(500, 'g')).toBe('500 g');
    expect(formatUnit(1, 'piece')).toBe('1 piece');
    expect(formatUnit(3, 'piece')).toBe('3 pieces');
    expect(formatPriceBasisLabel(300, 1, '1kg', 'kg')).toBe('₹300 per 1kg');
  });
});

describe('Predefined Pack Options & Separate Pack-Size Cart Items', () => {
  const mangoProduct = {
    _id: 'prod-mango',
    name: 'Mango Pickle',
    imageUrl: 'https://example.com/mango.jpg',
    measurementUnit: 'kg',
    price: 80,
    priceBasis: 1,
    priceBasisUnit: '100 g',
    availableQuantities: [
      { _id: 'opt-100', label: '100 g', price: 80 },
      { _id: 'opt-500', label: '500 g', price: 150 },
      { _id: 'opt-1kg', label: '1 kg', price: 280 }
    ],
    stockQuantity: 10,
    isActive: true,
    isStockAvailable: true
  };

  const legacyProduct = {
    _id: 'prod-legacy',
    name: 'Legacy Lemon Pickle',
    measurementUnit: 'kg',
    price: 260,
    priceBasis: 1,
    priceBasisUnit: '1kg',
    availableQuantities: [],
    stockQuantity: 10,
    isActive: true,
    isStockAvailable: true
  };

  it('returns admin-configured options with packSizeId and safe fallback for legacy products', () => {
    const opts = getEffectivePurchaseOptions(mangoProduct);
    expect(opts).toHaveLength(3);
    expect(opts[0]).toMatchObject({
      _id: 'opt-100',
      packSizeId: 'opt-100',
      label: '100 g',
      price: 80,
      availableStock: 100,
      isInStock: true
    });
    expect(opts[1]).toMatchObject({
      _id: 'opt-500',
      packSizeId: 'opt-500',
      label: '500 g',
      price: 150,
      availableStock: 20,
      isInStock: true
    });

    const fallback = getEffectivePurchaseOptions(legacyProduct);
    expect(fallback).toHaveLength(1);
    expect(fallback[0]).toMatchObject({
      _id: 'default',
      packSizeId: 'default',
      label: '1kg',
      price: 260,
      availableStock: 10,
      isInStock: true
    });
  });

  it('converts pack size labels cleanly into product inventory unit', () => {
    expect(parsePackAmountInProductUnit('500 g', 'kg')).toBe(0.5);
    expect(parsePackAmountInProductUnit('2 kg', 'g')).toBe(2000);
    expect(parsePackAmountInProductUnit('2 pieces', 'piece')).toBe(2);
    expect(parsePackAmountInProductUnit('Family Gift Box', 'kg')).toBeNull();
  });

  it('maintains separate cart entries for 100 g and 500 g of the same pickle with exact subtotals', () => {
    const state = buildCartState([
      {
        productId: 'prod-mango',
        packSizeId: 'opt-100',
        productName: 'Mango Pickle',
        packSize: '100 g',
        pricePerPack: 80,
        numberOfPacks: 2,
        product: mangoProduct
      },
      {
        productId: 'prod-mango',
        packSizeId: 'opt-500',
        productName: 'Mango Pickle',
        packSize: '500 g',
        pricePerPack: 150,
        numberOfPacks: 2,
        product: mangoProduct
      }
    ]);

    expect(state.hasIssues).toBe(false);
    expect(state.items).toHaveLength(2);
    expect(state.items[0].packSizeId).toBe('opt-100');
    expect(state.items[0].packSize).toBe('100 g');
    expect(state.items[0].numberOfPacks).toBe(2);
    expect(state.items[0].pricePerPack).toBe(80);
    expect(state.items[0].subtotal).toBe(160);

    expect(state.items[1].packSizeId).toBe('opt-500');
    expect(state.items[1].packSize).toBe('500 g');
    expect(state.items[1].numberOfPacks).toBe(2);
    expect(state.items[1].pricePerPack).toBe(150);
    expect(state.items[1].subtotal).toBe(300);

    expect(state.grandTotal).toBe(460);
  });

  it('ignores tampered localStorage prices/labels when reconciling against live catalog', () => {
    const liveMap = new Map([['prod-mango', mangoProduct]]);
    const state = buildCartState(
      [
        {
          productId: 'prod-mango',
          packSizeId: 'opt-500',
          packSize: '500 g (Free Hack)',
          pricePerPack: 1,
          numberOfPacks: 2,
          product: mangoProduct
        }
      ],
      liveMap
    );

    expect(state.items[0].packSize).toBe('500 g');
    expect(state.items[0].pricePerPack).toBe(150);
    expect(state.items[0].subtotal).toBe(300);
    expect(state.grandTotal).toBe(300);
  });

  it('persists separate pack-size entries with canonical fields in localStorage and handles legacy formats safely', () => {
    const backing = new Map();
    const mockStorage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => backing.set(k, String(v))
    };

    saveGuestCartToStorage(
      [
        {
          cartItemKey: 'prod-mango::opt-100',
          productId: 'prod-mango',
          packSizeId: 'opt-100',
          productName: 'Mango Pickle',
          packSize: '100 g',
          pricePerPack: 80,
          numberOfPacks: 2,
          subtotal: 160,
          product: mangoProduct
        },
        {
          cartItemKey: 'prod-mango::opt-500',
          productId: 'prod-mango',
          packSizeId: 'opt-500',
          productName: 'Mango Pickle',
          packSize: '500 g',
          pricePerPack: 150,
          numberOfPacks: 2,
          subtotal: 300,
          product: mangoProduct
        }
      ],
      mockStorage
    );

    const rawSaved = JSON.parse(backing.get(GUEST_CART_STORAGE_KEY));
    expect(rawSaved).toHaveLength(2);
    expect(rawSaved[0]).toMatchObject({
      productId: 'prod-mango',
      packSizeId: 'opt-100',
      productName: 'Mango Pickle',
      packSize: '100 g',
      pricePerPack: 80,
      numberOfPacks: 2,
      subtotal: 160
    });
    expect(rawSaved[1]).toMatchObject({
      productId: 'prod-mango',
      packSizeId: 'opt-500',
      productName: 'Mango Pickle',
      packSize: '500 g',
      pricePerPack: 150,
      numberOfPacks: 2,
      subtotal: 300
    });

    const reloaded = loadGuestCartFromStorage(mockStorage);
    expect(reloaded.items).toHaveLength(2);
    expect(reloaded.grandTotal).toBe(460);

    // Safely ignores old incompatible pre-pack storage entries without crashing
    mockStorage.setItem(
      GUEST_CART_STORAGE_KEY,
      JSON.stringify([{ productId: 'legacy-1', quantity: 0.5 }])
    );
    const safeReload = loadGuestCartFromStorage(mockStorage);
    expect(safeReload.items).toEqual([]);
  });

  it('validates customer mobile numbers cleanly', () => {
    expect(isValidCustomerPhone('9876543210')).toBe(true);
    expect(isValidCustomerPhone('+91 98765-43210')).toBe(true);
    expect(isValidCustomerPhone('12345')).toBe(false);
    expect(isValidCustomerPhone('1234567890')).toBe(false);
  });
});

describe('WhatsApp Message Generation & URL Encoding', () => {
  const customer = {
    name: 'Example Customer',
    phone: '9876543210'
  };

  it('lists separate pack sizes of the same pickle independently without merging', () => {
    const items = [
      {
        productId: 'prod-mango',
        packSizeId: 'opt-100',
        productName: 'Mango Pickle',
        packSize: '100 g',
        numberOfPacks: 2,
        pricePerPack: 80,
        subtotal: 160
      },
      {
        productId: 'prod-mango',
        packSizeId: 'opt-500',
        productName: 'Mango Pickle',
        packSize: '500 g',
        numberOfPacks: 2,
        pricePerPack: 150,
        subtotal: 300
      }
    ];

    const message = buildWhatsAppOrderMessage({
      customer,
      items,
      grandTotal: 460,
      deliveryAddress: 'Tanuku'
    });

    expect(message).toContain('Y.N.K PICKLES – NEW ORDER');
    expect(message).toContain('Customer: Example Customer');
    expect(message).toContain('1. Mango Pickle');
    expect(message).toContain('Pack Size: 100 g');
    expect(message).toContain('Number of Packs: 2');
    expect(message).toContain('Price Per Pack: ₹80');
    expect(message).toContain('Subtotal: ₹160');
    expect(message).toContain('2. Mango Pickle');
    expect(message).toContain('Pack Size: 500 g');
    expect(message).toContain('Price Per Pack: ₹150');
    expect(message).toContain('Subtotal: ₹300');
    expect(message).toContain('Product Subtotal: ₹460');
    expect(message).toContain('Delivery Charges: To be communicated by the store');
    expect(message).toContain(
      'Note: Additional delivery charges may apply for deliveries outside Tanuku. The final delivery charges will be communicated to you by the store.'
    );
    expect(message).not.toContain('₹10/km');
  });

  it('includes FREE DELIVERY inside Tanuku Circle and store-communicated policy outside without fabricated delivery fee', () => {
    const sampleItem = [
      {
        productId: 'prod-mango',
        packSizeId: 'opt-500',
        productName: 'Mango Pickle',
        packSize: '500 g',
        numberOfPacks: 2,
        pricePerPack: 150,
        subtotal: 300
      }
    ];

    const insideMsg = buildWhatsAppOrderMessage({
      customer,
      items: sampleItem,
      subtotal: 300,
      logistics: { isInside: true, logisticsCharge: 0 },
      deliveryAddress: 'Main Road, Tanuku'
    });
    expect(insideMsg).toContain('Product Subtotal: ₹300');
    expect(insideMsg).toContain('Delivery Charges: FREE DELIVERY (Inside Tanuku Circle)');
    expect(insideMsg).not.toContain('₹10/km');

    const outsideMsg = buildWhatsAppOrderMessage({
      customer,
      items: sampleItem,
      subtotal: 300,
      logistics: { isInside: false, logisticsCharge: null },
      deliveryAddress: 'Attili Road, West Godavari'
    });
    expect(outsideMsg).toContain('Product Subtotal: ₹300');
    expect(outsideMsg).toContain('Delivery Charges: To be communicated by the store');
    expect(outsideMsg).toContain(
      'Note: Additional delivery charges may apply for deliveries outside Tanuku. The final delivery charges will be communicated to you by the store.'
    );
    expect(outsideMsg).not.toContain('₹10/km');
    expect(outsideMsg).not.toContain('₹55');
  });

  it('creates clean wa.me URL without plus signs, spaces, or leading zeros', () => {
    expect(normalizeWhatsAppNumber('07989057316')).toBe('917989057316');
    expect(normalizeWhatsAppNumber('0091 79890-57316')).toBe('917989057316');
    expect(normalizeWhatsAppNumber('0000000000')).toBeNull();

    const url = createWhatsAppUrl('+91 98765-43210', 'Y.N.K PICKLES');
    expect(url).toBe('https://wa.me/919876543210?text=Y.N.K%20PICKLES');
    expect(createWhatsAppUrl('07989057316', 'Hi')).toBe('https://wa.me/917989057316?text=Hi');
    expect(createWhatsAppUrl('123', 'Hi')).toBeNull();
  });

  it('deduplicates concurrent reverse-geocoding requests for identical coordinates', async () => {
    const geocodeSpy = vi.fn(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                results: [{ formatted_address: 'RP Road, Tanuku, AP', place_id: 'gp-dedup' }]
              }),
            20
          )
        )
    );
    window.google = {
      maps: {
        Geocoder: class {
          geocode = geocodeSpy;
        }
      }
    };

    try {
      const [r1, r2] = await Promise.all([
        reverseGeocodeCoordinates(16.7541, 81.6811),
        reverseGeocodeCoordinates(16.7541, 81.6811)
      ]);
      expect(geocodeSpy).toHaveBeenCalledTimes(1);
      expect(r1.formattedAddress).toBe('RP Road, Tanuku, AP');
      expect(r2.formattedAddress).toBe('RP Road, Tanuku, AP');
    } finally {
      delete window.google;
    }
  });
});

describe('Strict Pack-Size Stock Limit Enforcement Utilities', () => {
  const mangoProduct = {
    _id: 'prod-stock-1',
    name: 'Mango Pickle',
    measurementUnit: 'kg',
    price: 120,
    priceBasis: 1,
    priceBasisUnit: '250 g',
    availableQuantities: [
      { _id: 'opt-250', label: '250 g', price: 120, stock: 10 },
      { _id: 'opt-500', label: '500 g', price: 220, stock: 5 },
      { _id: 'opt-1kg', label: '1 kg', price: 420, stock: 3 },
      { _id: 'opt-0', label: '100 g', price: 60, stock: 0 }
    ],
    stockQuantity: 18,
    isActive: true,
    isStockAvailable: true
  };

  it('resolves independent stock per pack size and accounts for existing cart packs', () => {
    const options = getEffectivePurchaseOptions(mangoProduct);
    expect(options.find((o) => o.packSizeId === 'opt-250').availableStock).toBe(10);
    expect(options.find((o) => o.packSizeId === 'opt-500').availableStock).toBe(5);
    expect(options.find((o) => o.packSizeId === 'opt-1kg').availableStock).toBe(3);
    expect(options.find((o) => o.packSizeId === 'opt-0').availableStock).toBe(0);

    const opt500 = options.find((o) => o.packSizeId === 'opt-500');
    const opt250 = options.find((o) => o.packSizeId === 'opt-250');

    // Already 3 packs of 500g in cart -> remaining 500g = 2, while 250g still has all 10!
    const existingCart = [
      { productId: 'prod-stock-1', packSizeId: 'opt-500', packSize: '500 g', numberOfPacks: 3, product: mangoProduct }
    ];
    expect(getRemainingAddablePacks(mangoProduct, opt500, existingCart)).toBe(2);
    expect(getRemainingAddablePacks(mangoProduct, opt250, existingCart)).toBe(10);
    expect(getMaxPacksForCartEntry(existingCart[0], existingCart)).toBe(5);
  });

  it('allows quantity within stock (10->5, 5->5) and blocks quantities exceeding stock (5->6) or zero stock', () => {
    const liveMap = new Map([['prod-stock-1', mangoProduct]]);

    const okState = buildCartState(
      [
        { productId: 'prod-stock-1', packSizeId: 'opt-250', numberOfPacks: 5 },
        { productId: 'prod-stock-1', packSizeId: 'opt-500', numberOfPacks: 5 }
      ],
      liveMap
    );
    expect(okState.hasIssues).toBe(false);
    expect(okState.grandTotal).toBe(5 * 120 + 5 * 220);

    const overState = buildCartState(
      [{ productId: 'prod-stock-1', packSizeId: 'opt-500', numberOfPacks: 6 }],
      liveMap
    );
    expect(overState.hasIssues).toBe(true);
    expect(overState.issues[0]).toContain('Only 5 packs are available');

    const zeroState = buildCartState(
      [{ productId: 'prod-stock-1', packSizeId: 'opt-0', numberOfPacks: 1 }],
      liveMap
    );
    expect(zeroState.hasIssues).toBe(true);
    expect(zeroState.issues[0]).toContain('out of stock');
  });
});
