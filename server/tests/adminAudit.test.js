import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import app from '../app.js';
import { User } from '../models/User.js';
import { Product } from '../models/Product.js';
import { Settings } from '../models/Settings.js';
import { signToken } from '../middleware/auth.js';

describe('Backend Admin Authentication, CORS, Proxy Cookies & Pack Pricing Audit', () => {
  const adminUser = {
    _id: new mongoose.Types.ObjectId('6500000000000000000000aa'),
    name: 'Root Admin',
    email: 'admin@ynkpickles.com',
    phone: '919876543210',
    role: 'admin',
    isActive: true,
    isEmailVerified: true,
    savedLocation: {}
  };

  const customerUser = {
    _id: new mongoose.Types.ObjectId('6500000000000000000000bb'),
    name: 'Guest Turned Customer',
    email: 'cust@example.com',
    phone: '919876500001',
    role: 'customer',
    isActive: true,
    isEmailVerified: true,
    savedLocation: {}
  };

  let origReadyStateDescriptor;

  beforeEach(() => {
    origReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => 1
    });
  });

  afterEach(() => {
    if (origReadyStateDescriptor) {
      Object.defineProperty(mongoose.connection, 'readyState', origReadyStateDescriptor);
    }
    vi.restoreAllMocks();
  });

  it('allows Vercel production/preview origins with credentials and rejects unknown origins with 403 (never 500)', async () => {
    const okProd = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://y-n-k-pickles.vercel.app');
    expect(okProd.status).toBe(200);
    expect(okProd.headers['access-control-allow-origin']).toBe('https://y-n-k-pickles.vercel.app');
    expect(okProd.headers['access-control-allow-credentials']).toBe('true');

    const okPreview = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://y-n-k-pickles-git-main.vercel.app');
    expect(okPreview.status).toBe(200);
    expect(okPreview.headers['access-control-allow-origin']).toBe(
      'https://y-n-k-pickles-git-main.vercel.app'
    );

    const blocked = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://evil-site.example.com');
    expect(blocked.status).toBe(403);
    expect(blocked.body.success).toBe(false);
  });

  it('logs in admin via phone or email with Vercel Origin & HTTPS proxy cookie + Bearer fallback, and blocks invalid credentials', async () => {
    const hashed = await bcrypt.hash('StrongPass@123', 6);
    const dbAdminDoc = {
      ...adminUser,
      comparePassword: (pw) => bcrypt.compare(pw, hashed)
    };

    const findOneSpy = vi.spyOn(User, 'findOne').mockImplementation(async (query) => {
      if (query?.phone === '919876543210' || query?.email === 'admin@ynkpickles.com') {
        return dbAdminDoc;
      }
      return null;
    });
    vi.spyOn(User, 'findById').mockImplementation(async (id) => {
      if (String(id) === String(adminUser._id)) return dbAdminDoc;
      return null;
    });

    // Invalid password
    const badRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://y-n-k-pickles.vercel.app')
      .set('X-Forwarded-Proto', 'https')
      .send({ identifier: '9876543210', password: 'WrongPassword' });
    expect(badRes.status).toBe(401);
    expect(badRes.body.success).toBe(false);

    // Valid phone login under Vercel Origin + HTTPS reverse proxy
    const okRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://y-n-k-pickles.vercel.app')
      .set('X-Forwarded-Proto', 'https')
      .send({ identifier: '9876543210', password: 'StrongPass@123' });

    expect(okRes.status).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.user.role).toBe('admin');
    expect(typeof okRes.body.token).toBe('string');

    const cookies = okRes.headers['set-cookie'] || [];
    expect(cookies.some((c) => c.includes('ynk_auth_token=') && c.includes('HttpOnly') && c.includes('SameSite=None') && c.includes('Secure'))).toBe(true);

    // Valid email login + Bearer /auth/me restoration
    const emailRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://y-n-k-pickles.vercel.app')
      .send({ identifier: 'admin@ynkpickles.com', password: 'StrongPass@123' });
    expect(emailRes.status).toBe(200);

    const meWithCookie = await request(app)
      .get('/api/v1/auth/me')
      .set('Origin', 'https://y-n-k-pickles.vercel.app')
      .set('Cookie', cookies[0].split(';')[0]);
    expect(meWithCookie.status).toBe(200);
    expect(meWithCookie.body.user.role).toBe('admin');

    const meWithBearer = await request(app)
      .get('/api/v1/auth/me')
      .set('Origin', 'https://y-n-k-pickles.vercel.app')
      .set('Authorization', `Bearer ${okRes.body.token}`);
    expect(meWithBearer.status).toBe(200);
    expect(meWithBearer.body.user.role).toBe('admin');

    // Logout clears cookie cleanly
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'https://y-n-k-pickles.vercel.app')
      .set('X-Forwarded-Proto', 'https');
    expect(logoutRes.status).toBe(200);
    expect((logoutRes.headers['set-cookie'] || []).join(';')).toContain('ynk_auth_token=;');

    expect(findOneSpy).toHaveBeenCalled();
  });

  it('enforces 401 unauthenticated and 403 non-admin role protection on all admin APIs', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue(customerUser);
    const customerToken = signToken(customerUser);

    const noAuth = await request(app).get('/api/v1/admin/stats');
    expect(noAuth.status).toBe(401);

    for (const path of [
      '/api/v1/admin/stats',
      '/api/v1/admin/products',
      '/api/v1/admin/settings/whatsapp',
      '/api/v1/admin/settings/email'
    ]) {
      const custAttempt = await request(app)
        .get(path)
        .set('Authorization', `Bearer ${customerToken}`);
      expect(custAttempt.status).toBe(403);
    }
  });

  it('returns 400 (not 500) on malformed product ID and updates multi-pack prices atomically', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue(adminUser);
    const adminToken = signToken(adminUser);

    const castErr = new Error('Cast to ObjectId failed');
    castErr.name = 'CastError';
    vi.spyOn(Product, 'findById').mockImplementation(async (id) => {
      if (id === 'bad-id') throw castErr;
      return {
        _id: '650000000000000000000011',
        name: 'Mango Pickle',
        measurementUnit: 'kg',
        price: 80,
        priceBasis: 1,
        priceBasisUnit: '100 g',
        availableQuantities: [
          { _id: '650000000000000000000021', label: '100 g', price: 80 },
          { _id: '650000000000000000000022', label: '500 g', price: 150 }
        ],
        save: vi.fn().mockResolvedValue(true)
      };
    });

    const badIdRes = await request(app)
      .get('/api/v1/admin/products/bad-id')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(badIdRes.status).toBe(400);

    const priceRes = await request(app)
      .patch('/api/v1/admin/products/650000000000000000000011/price')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        availableQuantities: [
          { _id: '650000000000000000000021', label: '100 g', price: 95 },
          { _id: '650000000000000000000022', label: '500 g', price: 175 }
        ]
      });

    expect(priceRes.status).toBe(200);
    expect(priceRes.body.product.price).toBe(95);
    expect(priceRes.body.product.availableQuantities).toHaveLength(2);
    expect(priceRes.body.product.availableQuantities[1].price).toBe(175);

    vi.spyOn(Settings, 'findOne').mockReturnValue({
      populate: vi.fn().mockResolvedValue({
        key: 'whatsapp',
        whatsappNumber: '917989057316',
        updatedBy: adminUser._id
      })
    });
    const waRes = await request(app)
      .get('/api/v1/admin/settings/whatsapp')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(waRes.status).toBe(200);
    expect(waRes.body.setting.whatsappNumber).toBe('917989057316');
  });

  it('allows admin per-pack stock updates and enforces HTTP 400 on strict oversized guest cart check & requires admin auth for stock deduction', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue(adminUser);
    const adminToken = signToken(adminUser);

    const editableProduct = {
      _id: '650000000000000000000055',
      name: 'Special Avakaya',
      measurementUnit: 'kg',
      price: 120,
      priceBasis: 1,
      priceBasisUnit: '250 g',
      stockQuantity: 15,
      isActive: true,
      isStockAvailable: true,
      availableQuantities: [
        { _id: '650000000000000000000061', label: '250 g', price: 120, stock: 10 },
        { _id: '650000000000000000000062', label: '500 g', price: 220, stock: 5 }
      ],
      save: vi.fn().mockResolvedValue(true)
    };

    vi.spyOn(Product, 'findById').mockResolvedValue(editableProduct);

    const stockUpdateRes = await request(app)
      .patch('/api/v1/admin/products/650000000000000000000055/stock')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        packStocks: [
          { packSizeId: '650000000000000000000061', label: '250 g', stock: 12 },
          { packSizeId: '650000000000000000000062', label: '500 g', stock: 0 }
        ]
      });
    expect(stockUpdateRes.status).toBe(200);
    expect(editableProduct.availableQuantities[0].stock).toBe(12);
    expect(editableProduct.availableQuantities[1].stock).toBe(0);

    // Public strict validation must return 400 when 500 g has stock 0
    vi.spyOn(Product, 'find').mockReturnValue({
      lean: async () => [editableProduct]
    });

    const strictFailRes = await request(app)
      .post('/api/v1/products/validate-cart')
      .send({
        strict: true,
        items: [
          {
            productId: '650000000000000000000055',
            packSizeId: '650000000000000000000062',
            numberOfPacks: 1
          }
        ]
      });
    expect(strictFailRes.status).toBe(400);
    expect(strictFailRes.body.code).toBe('STOCK_VALIDATION_FAILED');

    // Stock deduction endpoint remains strictly protected by admin auth
    const unauthDeduct = await request(app)
      .post('/api/v1/admin/stock/deduct-order')
      .send({ orderReference: 'WA-UNAUTH', items: [] });
    expect(unauthDeduct.status).toBe(401);
  });
});
