// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import App from '../App.jsx';
import { ToastProvider } from '../context/ToastContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { GUEST_CART_STORAGE_KEY, loadGuestCartFromStorage, getEffectivePurchaseOptions } from '../utils/cart.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MOCK_PRODUCTS = [
  {
    _id: 'p1',
    name: 'Mango Pickle',
    slug: 'mango-pickle',
    description: 'Authentic Andhra mango pickle',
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
  },
  {
    _id: 'p3',
    name: 'Chicken Pickle',
    slug: 'chicken-pickle',
    description: 'Spicy Andhra boneless chicken pickle',
    imageUrl: 'https://example.com/chicken.jpg',
    measurementUnit: 'kg',
    price: 120,
    priceBasis: 1,
    priceBasisUnit: '250 g',
    availableQuantities: [
      { _id: 'opt-c250', label: '250 g', price: 120 },
      { _id: 'opt-c500', label: '500 g', price: 230 }
    ],
    stockQuantity: 10,
    isActive: true,
    isStockAvailable: true
  },
  {
    _id: 'p2',
    name: 'Out of Stock Gongura Pickle',
    slug: 'out-of-stock-gongura',
    description: 'Sold out batch',
    imageUrl: 'https://example.com/gongura.jpg',
    measurementUnit: 'g',
    price: 35,
    priceBasis: 100,
    priceBasisUnit: '100 g',
    availableQuantities: [{ _id: 'opt-100g', label: '100 g', price: 35 }],
    stockQuantity: 0,
    isActive: true,
    isStockAvailable: false
  }
];

const flushTimersAndPromises = async (ms = 320) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

const renderAppAt = async (initialPath = '/') => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(
      <React.StrictMode>
        <MemoryRouter initialEntries={[initialPath]}>
          <ToastProvider>
            <AuthProvider>
              <CartProvider>
                <App />
              </CartProvider>
            </AuthProvider>
          </ToastProvider>
        </MemoryRouter>
      </React.StrictMode>
    );
  });

  await flushTimersAndPromises();

  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  };
};

describe('Separate Pack-Size Cart Items, Checkout & Admin Regression Suite', () => {
  let mockProducts = [];
  let mockAuthUser = null;
  let capturedAdminSaveBody = null;
  let capturedPricePatchBody = null;
  let capturedAuthHeaderSeen = null;
  let mockGeocodeDisplayName = 'NH16 Service Road, Tanuku, West Godavari, Andhra Pradesh 534211';
  let mockGeocodeShouldFail = false;
  let mockWhatsAppConfig = { ok: true, status: 200, whatsappNumber: '919988776655', isConfigured: true };
  let mockLogisticsQuote = {
    success: true,
    isInside: true,
    logisticsCharge: 0,
    deliveryStatus: 'FREE_DELIVERY',
    displayLabel: 'FREE DELIVERY'
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mockProducts = structuredClone(MOCK_PRODUCTS);
    mockAuthUser = null;
    capturedAdminSaveBody = null;
    capturedPricePatchBody = null;
    capturedAuthHeaderSeen = null;
    mockGeocodeDisplayName = 'NH16 Service Road, Tanuku, West Godavari, Andhra Pradesh 534211';
    mockGeocodeShouldFail = false;
    mockWhatsAppConfig = { ok: true, status: 200, whatsappNumber: '919988776655', isConfigured: true };
    mockLogisticsQuote = {
      success: true,
      isInside: true,
      logisticsCharge: 0,
      deliveryStatus: 'FREE_DELIVERY',
      displayLabel: 'FREE DELIVERY'
    };

    globalThis.fetch = vi.fn(async (url, options = {}) => {
      const urlStr = String(url);
      if (urlStr.includes('nominatim.openstreetmap.org/reverse')) {
        if (mockGeocodeShouldFail) {
          return { ok: false, status: 500, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            place_id: 'nom-123',
            display_name: mockGeocodeDisplayName
          })
        };
      }
      if (urlStr.includes('/api/v1/logistics/quote')) {
        return {
          ok: true,
          status: 200,
          json: async () => mockLogisticsQuote
        };
      }
      if (urlStr.includes('/api/v1/products/validate-cart')) {
        const body = JSON.parse(options.body || '{}');
        const items = (body.items || []).map((reqItem) => {
          const prod = mockProducts.find((p) => p._id === reqItem.productId);
          const reqPackId = reqItem.packSizeId || reqItem.optionId;
          const opts = prod ? getEffectivePurchaseOptions(prod) : [];
          const opt = opts.find((o) => o.packSizeId === reqPackId);
          const pricePerPack = opt ? opt.price : 0;
          const numberOfPacks = Number(reqItem.numberOfPacks ?? reqItem.packs) || 1;
          const availableStock = opt ? opt.availableStock : 0;
          const isOutOfStock = !prod || !prod.isActive || !opt || availableStock <= 0;
          const exceeds = Boolean(prod && opt && availableStock > 0 && numberOfPacks > availableStock);
          return {
            cartItemKey: `${reqItem.productId}::${reqPackId}`,
            productId: reqItem.productId,
            packSizeId: reqPackId,
            productName: prod ? prod.name : '',
            productImage: prod ? prod.imageUrl : '',
            packSize: opt ? opt.label : reqItem.packSize,
            pricePerPack,
            numberOfPacks,
            availableStock,
            hasPackSpecificStock: Boolean(opt && opt.stock !== null && opt.stock !== undefined),
            subtotal: pricePerPack * numberOfPacks,
            hasStockIssue: isOutOfStock || exceeds,
            stockIssueReason: !prod || !opt
              ? 'Unavailable'
              : availableStock <= 0
              ? 'Out of stock'
              : exceeds
              ? `Max available: ${availableStock} ${availableStock === 1 ? 'pack' : 'packs'} (requested ${numberOfPacks})`
              : null,
            product: prod ? { ...prod, availableQuantities: opts } : null
          };
        });
        const grandTotal = items.reduce((s, i) => s + (i.hasStockIssue ? 0 : i.subtotal), 0);
        const hasIssues = items.some((i) => i.hasStockIssue);
        const issues = items
          .filter((i) => i.hasStockIssue)
          .map((i) =>
            i.stockIssueReason?.startsWith('Max available:')
              ? `"${i.productName} (${i.packSize})": Only ${i.availableStock} ${
                  i.availableStock === 1 ? 'pack is' : 'packs are'
                } available in stock (requested: ${i.numberOfPacks}).`
              : `${i.productName || 'Product'}: ${i.stockIssueReason || 'Unavailable'}`
          );
        if (body.strict && hasIssues) {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              success: false,
              code: 'STOCK_VALIDATION_FAILED',
              message: issues[0] || 'Insufficient stock',
              valid: false,
              issues,
              cart: { items, grandTotal, hasIssues, issues }
            })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            valid: !hasIssues,
            cart: { items, grandTotal, hasIssues, issues }
          })
        };
      }
      if (urlStr.includes('/api/v1/products')) {
        const formatted = mockProducts.map((p) => {
          const opts = getEffectivePurchaseOptions(p);
          return {
            ...p,
            availableQuantities: opts,
            isStockAvailable: p.isActive !== false && opts.some((o) => o.availableStock > 0)
          };
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, count: formatted.length, products: formatted })
        };
      }
      if (urlStr.includes('/api/v1/settings/whatsapp')) {
        return {
          ok: mockWhatsAppConfig.ok,
          status: mockWhatsAppConfig.status,
          json: async () => ({
            success: mockWhatsAppConfig.ok && Boolean(mockWhatsAppConfig.whatsappNumber),
            whatsappNumber: mockWhatsAppConfig.whatsappNumber,
            isConfigured: mockWhatsAppConfig.isConfigured,
            message: mockWhatsAppConfig.ok ? undefined : 'Store settings unavailable'
          })
        };
      }
      if (urlStr.includes('/api/v1/auth/login')) {
        const body = JSON.parse(options.body || '{}');
        const id = String(body.identifier || body.phone || '').trim();
        if (
          (id === '919876543210' || id === '9876543210' || id === 'admin@ynkpickles.com') &&
          body.password === 'Admin@123'
        ) {
          mockAuthUser = {
            id: 'admin-1',
            name: 'Admin YNK',
            email: 'admin@ynkpickles.com',
            phone: '919876543210',
            role: 'admin'
          };
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, token: 'mock-admin-jwt', user: mockAuthUser })
          };
        }
        return {
          ok: false,
          status: 401,
          json: async () => ({ success: false, message: 'Invalid credentials.' })
        };
      }
      if (urlStr.includes('/api/v1/auth/logout')) {
        mockAuthUser = null;
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      if (urlStr.includes('/api/v1/auth/me')) {
        capturedAuthHeaderSeen = options?.headers?.Authorization || null;
        if (mockAuthUser) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, user: mockAuthUser })
          };
        }
        return {
          ok: false,
          status: 401,
          json: async () => ({ success: false, message: 'Authentication required.' })
        };
      }
      if (urlStr.includes('/api/v1/admin/settings/whatsapp')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            setting: { whatsappNumber: '917989057316', updatedAt: new Date().toISOString() }
          })
        };
      }
      if (urlStr.includes('/api/v1/admin/settings/email')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            settings: {
              senderEmail: 'admin@ynkpickles.com',
              senderName: 'Y.N.K Pickles',
              host: 'smtp.example.com',
              port: 587,
              secure: false,
              user: 'smtpuser',
              hasPassword: true,
              isConfigured: true
            }
          })
        };
      }
      if (urlStr.includes('/api/v1/admin/products/p1/price')) {
        capturedPricePatchBody = JSON.parse(options.body || '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, product: MOCK_PRODUCTS[0] })
        };
      }
      if (urlStr.includes('/api/v1/admin/stats')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            stats: {
              totalProducts: 3,
              activeProducts: 3,
              inStockProducts: 2,
              outOfStockProducts: 1,
              inactiveProducts: 0
            }
          })
        };
      }
      if (urlStr.includes('/api/v1/admin/products/') && urlStr.endsWith('/stock')) {
        const prodId = urlStr.split('/api/v1/admin/products/')[1].replace('/stock', '');
        const body = JSON.parse(options.body || '{}');
        const target = mockProducts.find((p) => p._id === prodId);
        if (target && Array.isArray(body.packStocks)) {
          body.packStocks.forEach((ps) => {
            const opt = target.availableQuantities.find(
              (o) => String(o._id) === String(ps.packSizeId) || o.label === ps.label
            );
            if (opt) opt.stock = ps.stock;
          });
          target.stockQuantity = target.availableQuantities.reduce((s, o) => s + (o.stock || 0), 0);
        } else if (target && body.stockQuantity !== undefined) {
          target.stockQuantity = body.stockQuantity;
        }
        return { ok: true, status: 200, json: async () => ({ success: true, product: target }) };
      }
      if (urlStr.includes('/api/v1/admin/products/p1')) {
        if (options.method === 'PATCH') {
          capturedAdminSaveBody = options.body;
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, product: mockProducts[0] })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, product: mockProducts[0] })
        };
      }
      if (urlStr.includes('/api/v1/admin/products')) {
        const formatted = mockProducts.map((p) => ({
          ...p,
          availableQuantities: getEffectivePurchaseOptions(p)
        }));
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, count: formatted.length, products: formatted })
        };
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({ success: false, message: 'Not found' })
      };
    });

    window.open = vi.fn(() => ({ opener: window, closed: false }));
  });

  afterEach(() => {
    delete window.google;
    vi.restoreAllMocks();
  });

  it('adds 2 packs of 100 g AND 2 packs of 500 g of Mango Pickle plus Chicken Pickle 250 g as separate cart items', async () => {
    const view = await renderAppAt('/');

    const mangoRadios = Array.from(
      view.container.querySelectorAll('[aria-label="Select Pack Size for Mango Pickle"] button[role="radio"]')
    );
    const opt100 = mangoRadios.find((b) => b.textContent.includes('100 g'));
    const opt500 = mangoRadios.find((b) => b.textContent.includes('500 g'));
    const mangoIncBtn = view.container.querySelector('button[aria-label="Increase packs for Mango Pickle"]');
    const getMangoAddBtn = () =>
      Array.from(view.container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Add to Cart') && b.textContent.includes('100 g') ||
        (b.textContent.includes('Add to Cart') && b.textContent.includes('500 g') && !b.textContent.includes('₹230'))
      );

    // 1. Add 2 packs of Mango Pickle 100 g (₹80 x 2 = ₹160)
    await act(async () => {
      opt100.click();
    });
    await act(async () => {
      mangoIncBtn.click();
    });
    const add100Btn = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent.includes('Add to Cart') && b.textContent.includes('2 × 100 g')
    );
    await act(async () => {
      add100Btn.click();
    });

    // 2. Add 2 packs of Mango Pickle 500 g (₹150 x 2 = ₹300)
    await act(async () => {
      opt500.click();
    });
    await act(async () => {
      mangoIncBtn.click();
    });
    const add500Btn = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent.includes('Add to Cart') && b.textContent.includes('2 × 500 g')
    );
    await act(async () => {
      add500Btn.click();
    });

    // 3. Add 1 pack of Chicken Pickle 250 g (₹120)
    const chickenAddBtn = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent.includes('Add to Cart') && b.textContent.includes('1 × 250 g')
    );
    await act(async () => {
      chickenAddBtn.click();
    });

    // Verify all 3 entries stored independently in localStorage & total pack badge = 5
    expect(view.container.querySelector('[data-testid="cart-badge"]').textContent).toBe('5');
    const saved = JSON.parse(localStorage.getItem(GUEST_CART_STORAGE_KEY));
    expect(saved).toHaveLength(3);
    expect(saved[0]).toMatchObject({
      productId: 'p1',
      packSizeId: 'opt-100',
      productName: 'Mango Pickle',
      packSize: '100 g',
      pricePerPack: 80,
      numberOfPacks: 2,
      subtotal: 160
    });
    expect(saved[1]).toMatchObject({
      productId: 'p1',
      packSizeId: 'opt-500',
      productName: 'Mango Pickle',
      packSize: '500 g',
      pricePerPack: 150,
      numberOfPacks: 2,
      subtotal: 300
    });
    expect(saved[2]).toMatchObject({
      productId: 'p3',
      packSizeId: 'opt-c250',
      productName: 'Chicken Pickle',
      packSize: '250 g',
      pricePerPack: 120,
      numberOfPacks: 1,
      subtotal: 120
    });
    expect(view.container.textContent).toContain('₹580');

    // Verify NO Order Now / Checkout / Order via WhatsApp buttons exist on Marketplace or Header
    const headerCartLink = view.container.querySelector('header a[href="/cart"]');
    expect(headerCartLink).not.toBeNull();
    expect(view.container.querySelectorAll('a[href="/checkout"]')).toHaveLength(0);
    const allButtonsAndLinks = Array.from(
      view.container.querySelectorAll('button, a')
    ).map((el) => el.textContent.trim());
    expect(allButtonsAndLinks.some((txt) => /Order Now|Order via WhatsApp|Checkout/i.test(txt))).toBe(false);
    expect(view.container.querySelector('[data-testid="marketplace-cart-banner"]')?.textContent).toContain(
      'View Cart'
    );

    // Check mobile dropdown also has Shopping Cart and no Order via WhatsApp link
    const toggleBtn = view.container.querySelector('button[aria-label="Toggle menu"]');
    await act(async () => {
      toggleBtn.click();
    });
    expect(view.container.querySelectorAll('a[href="/checkout"]')).toHaveLength(0);

    await view.unmount();
  });

  it('shows empty cart message, Continue Shopping button, and no order button when cart is empty', async () => {
    const view = await renderAppAt('/cart');

    expect(view.container.textContent).toContain(
      'Your cart is empty. Add some delicious pickles to continue.'
    );
    const continueBtn = Array.from(view.container.querySelectorAll('a[href="/"]')).find((el) =>
      el.textContent.includes('Continue Shopping')
    );
    expect(continueBtn).toBeDefined();
    const orderBtns = Array.from(view.container.querySelectorAll('button, a')).filter((el) =>
      /Proceed to Order|Order via WhatsApp/i.test(el.textContent)
    );
    expect(orderBtns).toHaveLength(0);

    await view.unmount();
  });

  it('disables Proceed to Order in Cart and guards Checkout when an item is unavailable or invalid', async () => {
    localStorage.setItem(
      GUEST_CART_STORAGE_KEY,
      JSON.stringify([
        {
          cartItemKey: 'p2::opt-100g',
          productId: 'p2',
          packSizeId: 'opt-100g',
          productName: 'Out of Stock Gongura Pickle',
          packSize: '100 g',
          pricePerPack: 35,
          numberOfPacks: 2,
          subtotal: 70,
          product: MOCK_PRODUCTS[2]
        }
      ])
    );

    const cartView = await renderAppAt('/cart');
    expect(cartView.container.textContent).toContain('Cart Updates Required Before Ordering');
    const proceedBtn = Array.from(cartView.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Proceed to Order')
    );
    expect(proceedBtn).toBeDefined();
    expect(proceedBtn.disabled).toBe(true);
    await cartView.unmount();

    const checkoutView = await renderAppAt('/checkout');
    expect(checkoutView.container.textContent).toContain('Cart Verification Required');
    expect(checkoutView.container.querySelector('form')).toBeNull();
    const returnToCartBtn = Array.from(
      checkoutView.container.querySelectorAll('a[href="/cart"]')
    ).find((el) => el.textContent.includes('Return to Cart'));
    expect(returnToCartBtn).toBeDefined();
    await checkoutView.unmount();
  });

  it('independently updates and removes 100 g vs 500 g entries of Mango Pickle and persists across refresh', async () => {
    localStorage.setItem(
      GUEST_CART_STORAGE_KEY,
      JSON.stringify([
        {
          cartItemKey: 'p1::opt-100',
          productId: 'p1',
          packSizeId: 'opt-100',
          productName: 'Mango Pickle',
          packSize: '100 g',
          pricePerPack: 80,
          numberOfPacks: 2,
          subtotal: 160,
          product: MOCK_PRODUCTS[0]
        },
        {
          cartItemKey: 'p1::opt-500',
          productId: 'p1',
          packSizeId: 'opt-500',
          productName: 'Mango Pickle',
          packSize: '500 g',
          pricePerPack: 150,
          numberOfPacks: 2,
          subtotal: 300,
          product: MOCK_PRODUCTS[0]
        }
      ])
    );

    // Mount CartPage and verify both entries, Grand Total ₹460, and active Proceed to Order button
    let view = await renderAppAt('/cart');
    expect(view.container.textContent).toContain('Pack Size: 100 g');
    expect(view.container.textContent).toContain('Pack Size: 500 g');
    expect(view.container.textContent).toContain('₹160');
    expect(view.container.textContent).toContain('₹300');
    expect(view.container.textContent).toContain('₹460');
    const proceedBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Proceed to Order')
    );
    expect(proceedBtn).toBeDefined();
    expect(proceedBtn.disabled).toBe(false);

    // Increase 100 g quantity (2 -> 3) and verify 500 g remains 2
    await act(async () => {
      view.container
        .querySelector('button[aria-label="Increase packs for Mango Pickle (100 g)"]')
        .click();
    });
    expect(view.container.querySelector('[data-testid="packs-p1::opt-100"]').textContent).toBe('3');
    expect(view.container.querySelector('[data-testid="packs-p1::opt-500"]').textContent).toBe('2');
    expect(view.container.textContent).toContain('₹540'); // 240 + 300

    // Decrease 500 g quantity (2 -> 1) and verify 100 g remains 3
    await act(async () => {
      view.container
        .querySelector('button[aria-label="Decrease packs for Mango Pickle (500 g)"]')
        .click();
    });
    expect(view.container.querySelector('[data-testid="packs-p1::opt-100"]').textContent).toBe('3');
    expect(view.container.querySelector('[data-testid="packs-p1::opt-500"]').textContent).toBe('1');
    expect(view.container.textContent).toContain('₹390'); // 240 + 150

    // Simulate page refresh (unmount & remount) -> verify both entries persist
    await view.unmount();
    view = await renderAppAt('/cart');
    expect(view.container.querySelector('[data-testid="packs-p1::opt-100"]').textContent).toBe('3');
    expect(view.container.querySelector('[data-testid="packs-p1::opt-500"]').textContent).toBe('1');
    expect(view.container.textContent).toContain('₹390');

    // Remove 100 g entry and verify 500 g remains in the cart
    await act(async () => {
      view.container
        .querySelector('button[aria-label="Remove Mango Pickle (100 g)"]')
        .click();
    });
    expect(view.container.querySelector('[data-testid="packs-p1::opt-100"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="packs-p1::opt-500"]').textContent).toBe('1');
    expect(view.container.textContent).toContain('₹150');

    await view.unmount();
  });

  it('lists both pack sizes separately in checkout and WhatsApp message with backend-verified prices', async () => {
    localStorage.setItem(
      GUEST_CART_STORAGE_KEY,
      JSON.stringify([
        {
          cartItemKey: 'p1::opt-100',
          productId: 'p1',
          packSizeId: 'opt-100',
          productName: 'Mango Pickle',
          packSize: '100 g',
          pricePerPack: 1, // tampered price
          numberOfPacks: 2,
          subtotal: 2,
          product: MOCK_PRODUCTS[0]
        },
        {
          cartItemKey: 'p1::opt-500',
          productId: 'p1',
          packSizeId: 'opt-500',
          productName: 'Mango Pickle',
          packSize: '500 g',
          pricePerPack: 1, // tampered price
          numberOfPacks: 2,
          subtotal: 2,
          product: MOCK_PRODUCTS[0]
        }
      ])
    );

    // Verify GPS button is primary and displayed BEFORE manual option, and geolocation is NOT auto-requested on load
    const getCurrentPositionSpy = vi.fn();
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: getCurrentPositionSpy }
    });

    const view = await renderAppAt('/checkout');
    expect(getCurrentPositionSpy).not.toHaveBeenCalled();

    const gpsBtn = view.container.querySelector('[data-testid="gps-location-btn"]');
    const manualBtn = view.container.querySelector('[data-testid="manual-address-btn"]');
    expect(gpsBtn).not.toBeNull();
    expect(manualBtn).not.toBeNull();
    expect(
      Boolean(gpsBtn.compareDocumentPosition(manualBtn) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);

    // Backend validation restores authoritative ₹160 + ₹300 = ₹460
    expect(view.container.textContent).toContain('₹460');

    const form = view.container.querySelector('form');
    const setInputValue = async (selector, value) => {
      const el = view.container.querySelector(selector);
      const proto =
        el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      await act(async () => {
        setter.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    await setInputValue('#checkout-name', 'Example Customer');
    await setInputValue('#checkout-phone', '9876543210');

    // Attempt submit with empty address -> must block checkout with exact error message
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(window.open).not.toHaveBeenCalled();
    expect(
      view.container.querySelector('[data-testid="address-validation-error"]').textContent
    ).toBe('Please provide your delivery address to continue.');

    // Whitespace-only address must also be rejected with exact error message
    await act(async () => {
      manualBtn.click();
    });
    await setInputValue('#checkout-address', '    \n   ');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(window.open).not.toHaveBeenCalled();
    expect(
      view.container.querySelector('[data-testid="address-validation-error"]').textContent
    ).toBe('Please provide your delivery address to continue.');

    // Enter valid manual address -> submits directly without extra confirmation step
    await setInputValue('#checkout-address', 'Door 4-12, Main Road, Tanuku');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushTimersAndPromises();

    expect(window.open).toHaveBeenCalledTimes(1);
    const [waUrl] = window.open.mock.calls[0];
    const decoded = decodeURIComponent(waUrl.split('?text=')[1]);
    expect(decoded).toContain('Address: Door 4-12, Main Road, Tanuku');
    expect(decoded).not.toContain('Location Map:');
    expect(decoded).toContain('1. Mango Pickle');
    expect(decoded).toContain('Pack Size: 100 g');
    expect(decoded).toContain('Price Per Pack: ₹80');
    expect(decoded).toContain('Subtotal: ₹160');
    expect(decoded).toContain('2. Mango Pickle');
    expect(decoded).toContain('Pack Size: 500 g');
    expect(decoded).toContain('Price Per Pack: ₹150');
    expect(decoded).toContain('Subtotal: ₹300');
    expect(decoded).toContain('Product Subtotal: ₹460');
    expect(decoded).toContain('Delivery Charges: To be communicated by the store');
    expect(decoded).toContain('Additional delivery charges may apply for deliveries outside Tanuku');
    expect(decoded).not.toContain('₹10/km');

    await view.unmount();
  });

  it('auto-populates delivery address directly from GPS without confirmation step, allows direct edits, and clears GPS if switched to manual', async () => {
    localStorage.setItem(
      GUEST_CART_STORAGE_KEY,
      JSON.stringify([
        {
          cartItemKey: 'p1::opt-100',
          productId: 'p1',
          packSizeId: 'opt-100',
          productName: 'Mango Pickle',
          packSize: '100 g',
          pricePerPack: 80,
          numberOfPacks: 1,
          subtotal: 80,
          product: MOCK_PRODUCTS[0]
        }
      ])
    );

    window.google = {
      maps: {
        Geocoder: class {
          async geocode() {
            return {
              results: [{ formatted_address: mockGeocodeDisplayName, place_id: 'gp-1' }]
            };
          }
        }
      }
    };

    const getCurrentPositionMock = vi.fn((successCb) => {
      setTimeout(() => {
        successCb({ coords: { latitude: 16.75432, longitude: 81.68123 } });
      }, 20);
    });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: getCurrentPositionMock }
    });

    const view = await renderAppAt('/checkout');
    expect(getCurrentPositionMock).not.toHaveBeenCalled();

    await act(async () => {
      view.container.querySelector('[data-testid="gps-location-btn"]').click();
    });
    expect(getCurrentPositionMock).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain('Detecting Live GPS Location...');

    await flushTimersAndPromises();

    // Address field is automatically populated cleanly with NO separate Confirm Location button
    expect(view.container.querySelector('[data-testid="confirm-address-btn"]')).toBeNull();
    const addrInput = view.container.querySelector('#checkout-address');
    expect(addrInput.value).toBe(
      'NH16 Service Road, Tanuku, West Godavari, Andhra Pradesh 534211'
    );
    expect(view.container.querySelector('[data-testid="checkout-delivery-status"]').textContent).toContain(
      'FREE DELIVERY'
    );

    // Edit auto-populated address directly and submit immediately (no confirm click needed)
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value'
    ).set;
    await act(async () => {
      setter.call(
        addrInput,
        'Flat 202, NH16 Service Road, Tanuku, West Godavari 534211'
      );
      addrInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const nameInput = view.container.querySelector('#checkout-name');
    const phoneInput = view.container.querySelector('#checkout-phone');
    const inputSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    ).set;
    await act(async () => {
      inputSetter.call(nameInput, 'Ramesh');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      inputSetter.call(phoneInput, '9876543210');
      phoneInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      view.container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushTimersAndPromises();

    expect(window.open).toHaveBeenCalledTimes(1);
    const decoded = decodeURIComponent(window.open.mock.calls[0][0].split('?text=')[1]);
    expect(decoded).toContain('Address: Flat 202, NH16 Service Road, Tanuku, West Godavari 534211');
    expect(decoded).toContain('Delivery Charges: FREE DELIVERY (Inside Tanuku Circle)');
    expect(decoded).toContain('Location Map: https://www.google.com/maps?q=16.75432,81.68123');
    expect(decoded).not.toContain('₹10/km');

    // Switching from GPS to Manual clears the prior GPS address so addresses never mix
    await act(async () => {
      const closeModalBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Keep Cart & Close')
      );
      if (closeModalBtn) closeModalBtn.click();
    });
    await act(async () => {
      view.container.querySelector('[data-testid="manual-address-btn"]').click();
    });
    expect(view.container.querySelector('#checkout-address').value).toBe('');
    expect(view.container.querySelector('[data-testid="gps-address-card"]')).toBeNull();

    await view.unmount();
  });

  it('handles GPS permission denied, unavailable, timeout, and geocoding failures without fake addresses', async () => {
    localStorage.setItem(
      GUEST_CART_STORAGE_KEY,
      JSON.stringify([
        {
          cartItemKey: 'p1::opt-100',
          productId: 'p1',
          packSizeId: 'opt-100',
          productName: 'Mango Pickle',
          packSize: '100 g',
          pricePerPack: 80,
          numberOfPacks: 1,
          subtotal: 80,
          product: MOCK_PRODUCTS[0]
        }
      ])
    );

    window.google = {
      maps: {
        Geocoder: class {
          async geocode() {
            throw new Error('OVER_QUERY_LIMIT');
          }
        }
      }
    };

    let nextGeoOutcome = { type: 'error', code: 1 };
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn((successCb, errorCb) => {
          if (nextGeoOutcome.type === 'error') {
            errorCb({
              code: nextGeoOutcome.code,
              PERMISSION_DENIED: 1,
              POSITION_UNAVAILABLE: 2,
              TIMEOUT: 3
            });
          } else {
            successCb({ coords: { latitude: 16.75, longitude: 81.68 } });
          }
        })
      }
    });

    const view = await renderAppAt('/checkout');

    // 1. Permission Denied (code 1)
    await act(async () => {
      view.container.querySelector('[data-testid="gps-location-btn"]').click();
    });
    expect(view.container.querySelector('[data-testid="gps-error-alert"]').textContent).toContain(
      'permission was denied'
    );
    expect(view.container.querySelector('[data-testid="manual-address-btn"]')).not.toBeNull();

    // 2. GPS Unavailable (code 2)
    nextGeoOutcome = { type: 'error', code: 2 };
    await act(async () => {
      view.container.querySelector('[data-testid="gps-location-btn"]').click();
    });
    expect(view.container.querySelector('[data-testid="gps-error-alert"]').textContent).toContain(
      'currently unavailable'
    );

    // 3. GPS Timeout (code 3)
    nextGeoOutcome = { type: 'error', code: 3 };
    await act(async () => {
      view.container.querySelector('[data-testid="gps-location-btn"]').click();
    });
    expect(view.container.querySelector('[data-testid="gps-error-alert"]').textContent).toContain(
      'timed out'
    );

    // 4. Geocoding failure -> never pre-fills a fake/guessed coordinate string
    nextGeoOutcome = { type: 'success' };
    mockGeocodeShouldFail = true;
    await act(async () => {
      view.container.querySelector('[data-testid="gps-location-btn"]').click();
    });
    await flushTimersAndPromises();

    expect(view.container.textContent).toContain('automatic street address lookup failed');
    const textarea = view.container.querySelector('#checkout-address');
    expect(textarea).not.toBeNull();
    expect(textarea.value).toBe('');

    await view.unmount();
  });

  it('handles missing WhatsApp number, popup blocker fallback, and shows store-communicated policy outside Tanuku with no ₹10/km fee', async () => {
    localStorage.setItem(
      GUEST_CART_STORAGE_KEY,
      JSON.stringify([
        {
          cartItemKey: 'p1::opt-100',
          productId: 'p1',
          packSizeId: 'opt-100',
          productName: 'Mango Pickle',
          packSize: '100 g',
          pricePerPack: 80,
          numberOfPacks: 1,
          subtotal: 80,
          product: MOCK_PRODUCTS[0]
        }
      ])
    );

    mockWhatsAppConfig = { ok: false, status: 503, whatsappNumber: '', isConfigured: false };
    mockLogisticsQuote = {
      success: true,
      isInside: false,
      logisticsCharge: null,
      deliveryStatus: 'OUTSIDE_CIRCLE',
      displayLabel: 'To be communicated by the store',
      explanation:
        'Note: Additional delivery charges may apply for deliveries outside Tanuku. The final delivery charges will be communicated to you by the store.'
    };
    mockGeocodeDisplayName = 'Attili Road, Relangi, Andhra Pradesh';
    window.google = {
      maps: {
        Geocoder: class {
          async geocode() {
            return { results: [{ formatted_address: mockGeocodeDisplayName, place_id: 'gp-out' }] };
          }
        }
      }
    };

    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn((successCb) => {
          successCb({
            coords: { latitude: 16.71, longitude: 81.61, accuracy: 25 },
            timestamp: Date.now()
          });
        })
      }
    });

    const view = await renderAppAt('/checkout');

    const setVal = async (selector, val) => {
      const el = view.container.querySelector(selector);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      await act(async () => {
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await setVal('#checkout-name', 'Sita');
    await setVal('#checkout-phone', '9876543210');

    await act(async () => {
      view.container.querySelector('[data-testid="gps-location-btn"]').click();
    });
    await flushTimersAndPromises();

    // Product subtotal stays ₹80, outside policy note is shown prominently, and zero ₹10/km fee appears
    expect(view.container.querySelector('[data-testid="checkout-delivery-status"]').textContent).toContain(
      'To be communicated by the store'
    );
    expect(view.container.querySelector('[data-testid="outside-tanuku-delivery-note"]').textContent).toContain(
      'Note: Additional delivery charges may apply for deliveries outside Tanuku. The final delivery charges will be communicated to you by the store.'
    );
    expect(view.container.querySelector('[data-testid="checkout-final-total"]').textContent).toBe('₹80');
    expect(view.container.textContent).not.toContain('₹10/km');

    // Click Place Order with WhatsApp while store WhatsApp number is unavailable -> clear error & cart intact
    await act(async () => {
      view.container
        .querySelector('[data-testid="place-order-whatsapp-btn"]')
        .closest('form')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushTimersAndPromises(360);

    expect(window.open).not.toHaveBeenCalled();
    expect(view.container.querySelector('[data-testid="order-submit-error"]').textContent).toContain(
      'unavailable'
    );
    expect(JSON.parse(localStorage.getItem(GUEST_CART_STORAGE_KEY))).toHaveLength(1);

    // Restore store WhatsApp number, simulate popup blocker returning null -> modal offers direct WhatsApp link & cart preserved
    mockWhatsAppConfig = { ok: true, status: 200, whatsappNumber: '917989057316', isConfigured: true };
    window.open = vi.fn(() => null);

    await act(async () => {
      view.container
        .querySelector('form')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushTimersAndPromises();

    expect(window.open).toHaveBeenCalledTimes(1);
    const decoded = decodeURIComponent(window.open.mock.calls[0][0].split('?text=')[1]);
    expect(decoded).toContain('Product Subtotal: ₹80');
    expect(decoded).toContain('Delivery Charges: To be communicated by the store');
    expect(decoded).toContain(
      'Note: Additional delivery charges may apply for deliveries outside Tanuku. The final delivery charges will be communicated to you by the store.'
    );
    expect(decoded).not.toContain('₹10/km');
    expect(view.container.textContent).toContain('Open WhatsApp Now');
    expect(JSON.parse(localStorage.getItem(GUEST_CART_STORAGE_KEY))).toHaveLength(1);

    await view.unmount();
  });

  it('never populates stale >30s cached GPS position as current address and deduplicates simultaneous geocode requests', async () => {
    localStorage.setItem(
      GUEST_CART_STORAGE_KEY,
      JSON.stringify([
        {
          cartItemKey: 'p1::opt-100',
          productId: 'p1',
          packSizeId: 'opt-100',
          productName: 'Mango Pickle',
          packSize: '100 g',
          pricePerPack: 80,
          numberOfPacks: 1,
          subtotal: 80,
          product: MOCK_PRODUCTS[0]
        }
      ])
    );

    let callNum = 0;
    const geocodeSpy = vi.fn(async ({ location }) => ({
      results: [
        {
          formatted_address:
            location.lat > 16.755
              ? 'Fresh GPS Street, Tanuku 534211'
              : 'Stale Cached Road, Tanuku 534211',
          place_id: 'gp-refine'
        }
      ]
    }));
    window.google = {
      maps: {
        Geocoder: class {
          geocode = geocodeSpy;
        }
      }
    };

    const geoSpy = vi.fn((successCb) => {
      callNum += 1;
      if (callNum === 1) {
        // Stale cached location (45s old > 30s threshold): must NOT be used as verified current address
        successCb({
          coords: { latitude: 16.751, longitude: 81.681, accuracy: 300 },
          timestamp: Date.now() - 45000
        });
      } else {
        // Fresh high-accuracy fix arriving 30ms later
        setTimeout(() => {
          successCb({
            coords: { latitude: 16.759, longitude: 81.689, accuracy: 12 },
            timestamp: Date.now()
          });
        }, 30);
      }
    });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: geoSpy }
    });

    const view = await renderAppAt('/checkout');

    await act(async () => {
      view.container.querySelector('[data-testid="gps-location-btn"]').click();
      // Duplicate rapid click while locating must be ignored
      view.container.querySelector('[data-testid="gps-location-btn"]').click();
    });
    await flushTimersAndPromises();

    // Only fresh fix is geocoded and populated directly into #checkout-address
    expect(geoSpy).toHaveBeenCalledTimes(2);
    expect(geocodeSpy).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('#checkout-address').value).toBe(
      'Fresh GPS Street, Tanuku 534211'
    );

    await view.unmount();
  });

  it('keeps admin login, dashboard, and pack-size product management working securely', async () => {
    const unauthView = await renderAppAt('/admin/dashboard');
    expect(unauthView.container.textContent).toContain('YNK Operations');
    await unauthView.unmount();

    mockAuthUser = {
      id: 'admin-1',
      name: 'Admin YNK',
      phone: '919876543210',
      role: 'admin'
    };

    const editView = await renderAppAt('/admin/products/p1/edit');
    expect(editView.container.textContent).toContain('Available Purchase Quantities');
    expect(editView.container.querySelector('input[aria-label="Pack size 1"]').value).toBe('100 g');
    expect(editView.container.querySelector('input[aria-label="Pack size 2"]').value).toBe('500 g');

    const form = editView.container.querySelector('form');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushTimersAndPromises();

    expect(capturedAdminSaveBody).toBeInstanceOf(FormData);
    const savedOptions = JSON.parse(capturedAdminSaveBody.get('availableQuantities'));
    expect(savedOptions).toHaveLength(3);

    await editView.unmount();
  });

  it('handles admin login (valid & invalid), session persistence across refresh, multi-pack quick price edit, settings & logout', async () => {
    const loginView = await renderAppAt('/admin/login');
    const setField = async (selector, val) => {
      const el = loginView.container.querySelector(selector);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      await act(async () => {
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    // 1. Invalid password shows explicit error alert & stays on login
    await setField('#admin-identifier', '9876543210');
    await setField('#admin-password', 'WrongPass');
    await act(async () => {
      loginView.container
        .querySelector('form')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushTimersAndPromises();
    expect(loginView.container.querySelector('[data-testid="admin-login-error"]').textContent).toContain(
      'Invalid credentials'
    );

    // 2. Valid login via email -> saves session token & enters Operations Command Center
    await setField('#admin-identifier', 'admin@ynkpickles.com');
    await setField('#admin-password', 'Admin@123');
    await act(async () => {
      loginView.container
        .querySelector('form')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushTimersAndPromises();

    expect(sessionStorage.getItem('ynk_admin_session_token')).toBe('mock-admin-jwt');
    expect(loginView.container.textContent).toContain('Operations Command Center');
    expect(loginView.container.textContent).toContain('Total Catalog');

    // 3. Open multi-pack Quick Price Edit modal from Dashboard and update 500 g pack price
    const editPriceBtn = Array.from(loginView.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Edit Price')
    );
    await act(async () => {
      editPriceBtn.click();
    });
    const pack500Input = loginView.container.querySelector('input[aria-label="Price for 500 g"]');
    expect(pack500Input).not.toBeNull();
    const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      inputSetter.call(pack500Input, '165');
      pack500Input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const savePriceBtn = Array.from(loginView.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Save Changes')
    );
    await act(async () => {
      savePriceBtn.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushTimersAndPromises();

    expect(capturedPricePatchBody?.availableQuantities?.[1]).toMatchObject({
      label: '500 g',
      price: 165
    });

    // 4. Simulate page refresh on /admin/dashboard -> Bearer token persists session cleanly
    await loginView.unmount();
    const refreshView = await renderAppAt('/admin/dashboard');
    expect(capturedAuthHeaderSeen).toBe('Bearer mock-admin-jwt');
    expect(refreshView.container.textContent).toContain('Operations Command Center');

    // 5. Logout clears session token & redirects to Admin Login
    const logoutBtn = Array.from(refreshView.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Admin Logout')
    );
    await act(async () => {
      logoutBtn.click();
    });
    await flushTimersAndPromises();
    expect(sessionStorage.getItem('ynk_admin_session_token')).toBeNull();
    expect(refreshView.container.textContent).toContain('YNK Operations');

    await refreshView.unmount();
  });

  it('handles restricted localStorage cleanly without blank white pages', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      }
    });
    try {
      const cart = loadGuestCartFromStorage();
      expect(cart.items).toEqual([]);
      expect(cart.grandTotal).toBe(0);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, 'localStorage', originalDescriptor);
      }
    }
  });

  it('enforces strict per-pack stock limits in Marketplace & Cart (1->3->5 allowed, 6 & manual 8 blocked, 0 disabled)', async () => {
    // Configure pack-specific stock: 250g=10 packs, 500g=5 packs, 100g=0 packs
    mockProducts[0] = {
      ...mockProducts[0],
      stockQuantity: 15,
      availableQuantities: [
        { _id: 'opt-250', label: '250 g', price: 120, stock: 10 },
        { _id: 'opt-500', label: '500 g', price: 220, stock: 5 },
        { _id: 'opt-0', label: '100 g', price: 60, stock: 0 }
      ]
    };

    const marketView = await renderAppAt('/');

    // Zero-stock pack size (100 g) shows Out of Stock & disables Add to Cart
    const radios = Array.from(
      marketView.container.querySelectorAll('[aria-label="Select Pack Size for Mango Pickle"] button[role="radio"]')
    );
    await act(async () => {
      radios.find((b) => b.textContent.includes('100 g')).click();
    });
    const zeroAddBtn = Array.from(marketView.container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Out of Stock'
    );
    expect(zeroAddBtn).toBeDefined();
    expect(zeroAddBtn.disabled).toBe(true);

    // Select 500 g (stock = 5 packs): plus button stops strictly at 5
    await act(async () => {
      radios.find((b) => b.textContent.includes('500 g')).click();
    });
    expect(marketView.container.textContent).toContain('Available: 5 packs');

    const incBtn = marketView.container.querySelector('button[aria-label="Increase packs for Mango Pickle"]');
    const add500Btn = () =>
      Array.from(marketView.container.querySelectorAll('button')).find(
        (b) => b.textContent.includes('Add to Cart') && b.textContent.includes('500 g')
      );

    // Add 1 pack initially
    await act(async () => {
      add500Btn().click();
    });
    expect(marketView.container.textContent).toContain('Available: 5 packs (4 left)');

    // Try clicking + 10 times on Marketplace -> capped at remaining 4 (total 5) and + button disables!
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        if (!incBtn.disabled) incBtn.click();
      });
    }
    expect(incBtn.disabled).toBe(true);

    await marketView.unmount();

    // Navigate to Cart and test 1 -> 3 -> 5 allowed, 6 blocked, manual 8 blocked, 0 blocked
    const cartView = await renderAppAt('/cart');
    expect(cartView.container.querySelector('[data-testid="max-stock-p1::opt-500"]').textContent).toContain(
      'Max available: 5 packs'
    );

    const cartIncBtn = cartView.container.querySelector(
      'button[aria-label="Increase packs for Mango Pickle (500 g)"]'
    );
    // 1 -> 3 -> 5
    for (let k = 0; k < 4; k++) {
      await act(async () => {
        cartIncBtn.click();
      });
    }
    expect(cartView.container.querySelector('[data-testid="packs-p1::opt-500"]').textContent).toBe('5');
    // At stock 5: + button is disabled so increasing to 6 is blocked!
    expect(cartIncBtn.disabled).toBe(true);

    // Manual input entry of 8 -> strictly blocked & Proceed to Order disabled!
    const packInput = cartView.container.querySelector('[data-testid="pack-input-p1::opt-500"]');
    const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      inputSetter.call(packInput, '8');
      packInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(cartView.container.querySelector('[data-testid="pack-error-p1::opt-500"]').textContent).toContain(
      'exceeds maximum available stock (5 packs)'
    );
    expect(cartView.container.querySelector('[data-testid="packs-p1::opt-500"]').textContent).toBe('5');
    const proceedBtn = Array.from(cartView.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Proceed to Order')
    );
    expect(proceedBtn.disabled).toBe(true);

    // Manual entry of 0 -> rejected; never sets quantity to 0
    await act(async () => {
      inputSetter.call(packInput, '0');
      packInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(cartView.container.querySelector('[data-testid="packs-p1::opt-500"]').textContent).toBe('5');
    expect(cartView.container.querySelector('[data-testid="pack-error-p1::opt-500"]').textContent).toContain(
      'at least 1 pack'
    );

    // Fix input back to 5 -> valid again
    await act(async () => {
      inputSetter.call(packInput, '5');
      packInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(proceedBtn.disabled).toBe(false);

    await cartView.unmount();

    // Simulate admin reducing stock for 500g from 5 -> 2 after customer loaded checkout!
    const checkoutView = await renderAppAt('/checkout');
    const nameEl = checkoutView.container.querySelector('#checkout-name');
    const phoneEl = checkoutView.container.querySelector('#checkout-phone');
    const addrEl = checkoutView.container.querySelector('#checkout-address');
    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    await act(async () => {
      inputSetter.call(nameEl, 'Kiran');
      nameEl.dispatchEvent(new Event('input', { bubbles: true }));
      inputSetter.call(phoneEl, '9876543210');
      phoneEl.dispatchEvent(new Event('input', { bubbles: true }));
      taSetter.call(addrEl, '12 Main Road, Tanuku');
      addrEl.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Backend stock drops to 2 right before customer clicks Place Order with WhatsApp
    mockProducts[0].availableQuantities[1].stock = 2;

    await act(async () => {
      checkoutView.container
        .querySelector('form')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushTimersAndPromises();

    // WhatsApp MUST NOT open, cart quantity is NOT silently altered, and updated limit is shown
    expect(window.open).not.toHaveBeenCalled();
    expect(checkoutView.container.textContent).toContain('Cart Verification Required');
    expect(checkoutView.container.textContent).toContain('Only 2 packs are available');
    expect(JSON.parse(localStorage.getItem(GUEST_CART_STORAGE_KEY))[0].numberOfPacks).toBe(5);

    await checkoutView.unmount();
  });

  it('lets admin update individual pack-size stock from AdminStockPage and reflects immediately in storefront', async () => {
    mockAuthUser = { id: 'admin-1', name: 'Admin YNK', role: 'admin' };
    mockProducts[0] = {
      ...mockProducts[0],
      stockQuantity: 15,
      availableQuantities: [
        { _id: 'opt-250', label: '250 g', price: 120, stock: 10 },
        { _id: 'opt-500', label: '500 g', price: 220, stock: 5 }
      ]
    };

    const stockView = await renderAppAt('/admin/stock');
    const pack500Input = stockView.container.querySelector('input[aria-label="Mango Pickle 500 g stock"]');
    expect(pack500Input).not.toBeNull();
    expect(pack500Input.value).toBe('5');

    const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      inputSetter.call(pack500Input, '0');
      pack500Input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const saveBtn = Array.from(stockView.container.querySelectorAll('button')).find(
      (b) => b.textContent.includes('Save Stock') && !b.disabled
    );
    await act(async () => {
      saveBtn.click();
    });
    await flushTimersAndPromises();

    expect(mockProducts[0].availableQuantities[1].stock).toBe(0);
    expect(mockProducts[0].availableQuantities[0].stock).toBe(10);

    await stockView.unmount();
  });
});
