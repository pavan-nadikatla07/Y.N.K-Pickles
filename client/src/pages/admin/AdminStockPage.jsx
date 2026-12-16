import React, { useState, useEffect } from 'react';
import { api, resolveAssetUrl } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import {
  Layers,
  Check,
  AlertTriangle,
  Search,
  RefreshCw,
  Plus,
  Minus,
  Ban,
  PackageCheck,
  CheckCircle,
  XCircle,
  Filter
} from 'lucide-react';

export const AdminStockPage = () => {
  const { success, error } = useToast();
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [unitFilter, setUnitFilter] = useState('all');
  const [stockStatusFilter, setStockStatusFilter] = useState('all');

  const [savingId, setSavingId] = useState(null);
  const [togglingActiveId, setTogglingActiveId] = useState(null);
  const [stockInputs, setStockInputs] = useState({});
  const [packStockInputs, setPackStockInputs] = useState({});

  // Verified WhatsApp Order Acceptance -> Atomic Stock Deduction State
  const [orderRefInput, setOrderRefInput] = useState('');
  const [deductProductId, setDeductProductId] = useState('');
  const [deductPackId, setDeductPackId] = useState('');
  const [deductPacksCount, setDeductPacksCount] = useState('1');
  const [deductingOrder, setDeductingOrder] = useState(false);

  const fetchProducts = async () => {
    try {
      setLoading(true);
      const data = await api.getAdminProducts();
      if (data.success && data.products) {
        setProducts(data.products);
        const initialMap = {};
        const initialPackMap = {};
        data.products.forEach((p) => {
          initialMap[p._id] = p.stockQuantity;
          const pMap = {};
          (p.availableQuantities || []).forEach((opt) => {
            const optKey = String(opt._id || opt.packSizeId || opt.label);
            pMap[optKey] = opt.stock !== null && opt.stock !== undefined ? String(opt.stock) : '';
          });
          initialPackMap[p._id] = pMap;
        });
        setStockInputs(initialMap);
        setPackStockInputs(initialPackMap);
      }
    } catch (err) {
      error(err.message || 'Failed to fetch inventory from database.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProducts();
  }, []);

  const handleStockChange = (productId, val) => {
    setStockInputs((prev) => ({ ...prev, [productId]: val }));
  };

  const handleAdjustStock = (product, delta) => {
    const current = parseFloat(stockInputs[product._id] ?? product.stockQuantity) || 0;
    const nextVal = Math.max(0, current + delta);
    setStockInputs((prev) => ({ ...prev, [product._id]: nextVal }));
  };

  const handleSetZeroStock = (product) => {
    setStockInputs((prev) => ({ ...prev, [product._id]: 0 }));
    if (Array.isArray(product.availableQuantities) && product.availableQuantities.length > 0) {
      setPackStockInputs((prev) => {
        const nextForProd = { ...(prev[product._id] || {}) };
        product.availableQuantities.forEach((opt) => {
          const optKey = String(opt._id || opt.packSizeId || opt.label);
          if (nextForProd[optKey] !== '') {
            nextForProd[optKey] = '0';
          }
        });
        return { ...prev, [product._id]: nextForProd };
      });
    }
  };

  const handlePackStockChange = (productId, optKey, val) => {
    setPackStockInputs((prev) => ({
      ...prev,
      [productId]: {
        ...(prev[productId] || {}),
        [optKey]: val
      }
    }));
  };

  const handleAdjustPackStock = (productId, optKey, currentRaw, delta) => {
    const current = parseInt(currentRaw, 10) || 0;
    const nextVal = Math.max(0, current + delta);
    handlePackStockChange(productId, optKey, String(nextVal));
  };

  const handleSaveStock = async (product) => {
    const packMap = packStockInputs[product._id] || {};
    const options = Array.isArray(product.availableQuantities) ? product.availableQuantities : [];
    const packStocks = [];

    for (const opt of options) {
      const optKey = String(opt._id || opt.packSizeId || opt.label);
      const rawVal = packMap[optKey];
      if (rawVal === undefined || String(rawVal).trim() === '') {
        packStocks.push({ packSizeId: optKey, label: opt.label, stock: null });
      } else {
        const parsedPack = Number(rawVal);
        if (!Number.isFinite(parsedPack) || parsedPack < 0 || !Number.isInteger(parsedPack)) {
          error(`Pack stock for "${product.name} (${opt.label})" must be a whole number >= 0.`);
          return;
        }
        packStocks.push({ packSizeId: optKey, label: opt.label, stock: Math.floor(parsedPack) });
      }
    }

    const usesPackStocks = packStocks.some((p) => p.stock !== null);
    const newQty = parseFloat(stockInputs[product._id]);
    if (!usesPackStocks && (isNaN(newQty) || newQty < 0)) {
      error('Please enter a valid non-negative stock quantity.');
      return;
    }

    try {
      setSavingId(product._id);
      const payload = usesPackStocks
        ? { packStocks }
        : { stockQuantity: newQty, ...(packStocks.length > 0 ? { packStocks } : {}) };
      const data = await api.updateStock(product._id, payload);
      if (data.success) {
        success(`Stock for "${product.name}" saved in MongoDB.`);
        fetchProducts();
      }
    } catch (err) {
      error(err.message || 'Failed to update stock quantity.');
    } finally {
      setSavingId(null);
    }
  };

  const handleDeductAcceptedOrder = async (e) => {
    e.preventDefault();
    if (!orderRefInput.trim()) {
      error('Enter a unique WhatsApp order reference ID (e.g. WA-1042) before deducting stock.');
      return;
    }
    if (!deductProductId) {
      error('Select a pickle product.');
      return;
    }
    const packs = Number(deductPacksCount);
    if (!Number.isInteger(packs) || packs < 1) {
      error('Packs ordered must be a positive whole number.');
      return;
    }

    try {
      setDeductingOrder(true);
      const res = await api.deductOrderStock({
        orderReference: orderRefInput.trim(),
        items: [
          {
            productId: deductProductId,
            packSizeId: deductPackId || undefined,
            numberOfPacks: packs
          }
        ]
      });
      if (res.success) {
        success(`Verified order ${res.orderReference} deducted ${packs} pack(s) atomically.`);
        setOrderRefInput('');
        setDeductPacksCount('1');
        fetchProducts();
      }
    } catch (err) {
      error(err.message || 'Could not deduct stock for order.');
    } finally {
      setDeductingOrder(false);
    }
  };

  const handleToggleActive = async (product) => {
    try {
      setTogglingActiveId(product._id);
      const updated = !product.isActive;
      const data = await api.updateProduct(product._id, { isActive: updated });
      if (data.success) {
        success(
          `"${product.name}" is now ${updated ? 'Active & Discoverable' : 'Inactive & Hidden'}.`
        );
        fetchProducts();
      }
    } catch (err) {
      error(err.message || 'Could not update active status.');
    } finally {
      setTogglingActiveId(null);
    }
  };

  // Filter products
  const filtered = products.filter((p) => {
    const matchesSearch =
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.slug.toLowerCase().includes(search.toLowerCase());

    const matchesUnit = unitFilter === 'all' || p.measurementUnit === unitFilter;

    let matchesStock = true;
    if (stockStatusFilter === 'in_stock') matchesStock = p.stockQuantity > 0;
    if (stockStatusFilter === 'out_of_stock') matchesStock = p.stockQuantity <= 0;
    if (stockStatusFilter === 'low_stock') {
      const threshold = p.measurementUnit === 'g' ? 500 : 5;
      matchesStock = p.stockQuantity > 0 && p.stockQuantity <= threshold;
    }

    return matchesSearch && matchesUnit && matchesStock;
  });

  return (
    <div className="space-y-6">
      {/* Header (Agrinex Command Pattern) */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-display font-black text-stone-900 tracking-tight">
              Stock & Inventory Management
            </h1>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-blue-100 text-blue-800 border border-blue-200">
              Live Stock
            </span>
          </div>
          <p className="text-xs text-stone-500 mt-0.5">
            Real-time kitchen storage levels. Zero stock automatically disables customer purchase on storefront.
          </p>
        </div>

        <button
          onClick={fetchProducts}
          disabled={loading}
          className="flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl text-xs font-bold text-stone-700 transition shadow-2xs"
          title="Refresh Stock Data"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Stock</span>
        </button>
      </div>

      {/* Search & Filter Bar */}
      <div className="bg-white p-4 rounded-3xl border border-stone-200/90 shadow-2xs space-y-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by pickle name..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl bg-stone-50 border border-stone-200 text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 scrollbar-none">
            {[
              { id: 'all', label: 'All Inventory' },
              { id: 'in_stock', label: 'In Stock' },
              { id: 'low_stock', label: 'Low Stock' },
              { id: 'out_of_stock', label: 'Out of Stock' }
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setStockStatusFilter(f.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                  stockStatusFilter === f.id
                    ? 'bg-stone-900 text-white shadow-sm'
                    : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {/* Unit Filters */}
        <div className="flex items-center gap-2 pt-2 border-t border-stone-100 text-xs">
          <span className="text-[11px] font-bold text-stone-400 uppercase tracking-wider">
            Unit:
          </span>
          <div className="flex items-center gap-1">
            {[
              { id: 'all', label: 'All' },
              { id: 'kg', label: 'Kilograms (kg)' },
              { id: 'g', label: 'Grams (g)' },
              { id: 'piece', label: 'Pieces/Jars' }
            ].map((u) => (
              <button
                key={u.id}
                onClick={() => setUnitFilter(u.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition ${
                  unitFilter === u.id
                    ? 'bg-amber-100 text-amber-900 font-bold border border-amber-300'
                    : 'text-stone-500 hover:bg-stone-100'
                }`}
              >
                {u.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Stock Cards Grid (Agrinex Card Layout) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {loading ? (
          <div className="col-span-full py-16 text-center text-stone-400">
            <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-stone-400" />
            <span>Loading inventory records...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="col-span-full py-16 text-center text-stone-400 bg-white rounded-3xl border border-stone-200">
            <p className="text-sm font-bold text-stone-700">No products match current stock filters.</p>
            <button
              onClick={() => {
                setSearch('');
                setUnitFilter('all');
                setStockStatusFilter('all');
              }}
              className="mt-3 px-3 py-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 text-xs font-bold"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          filtered.map((product) => {
            const currentVal = stockInputs[product._id];
            const parsedCurrentVal = parseFloat(currentVal);
            const productPackMap = packStockInputs[product._id] || {};
            const packChanged = (product.availableQuantities || []).some((opt) => {
              const optKey = String(opt._id || opt.packSizeId || opt.label);
              const savedRaw = opt.stock !== null && opt.stock !== undefined ? String(opt.stock) : '';
              return (productPackMap[optKey] ?? '') !== savedRaw;
            });
            const hasChanged =
              packChanged || (!isNaN(parsedCurrentVal) && parsedCurrentVal !== product.stockQuantity);
            const hasPackStockMode = (product.availableQuantities || []).some(
              (opt) => opt.stock !== null && opt.stock !== undefined
            );
            const isOutOfStock = hasPackStockMode
              ? product.availableQuantities.every((opt) => Number(opt.stock ?? 0) <= 0)
              : product.stockQuantity <= 0;
            const deltaStep = product.measurementUnit === 'g' ? 500 : 5;

            return (
              <div
                key={product._id}
                className={`bg-white rounded-3xl border p-5 shadow-2xs hover:shadow-sm transition-all flex flex-col justify-between space-y-4 ${
                  isOutOfStock
                    ? 'border-red-300 bg-red-50/20 ring-1 ring-red-100'
                    : 'border-stone-200/90'
                }`}
              >
                {/* Card Top: Visual & Identity */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={resolveAssetUrl(product.imageUrl)}
                      alt={product.name}
                      onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src =
                          'https://images.unsplash.com/photo-1589301760014-d929f3979dbc?auto=format&fit=crop&w=400&q=80';
                      }}
                      className="w-14 h-14 rounded-2xl object-cover bg-stone-100 border border-stone-200 shrink-0 shadow-2xs"
                    />
                    <div className="min-w-0">
                      <h3 className="font-bold text-stone-900 text-sm truncate">
                        {product.name}
                      </h3>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="font-mono font-bold uppercase px-2 py-0.5 rounded bg-stone-100 text-stone-700 text-[10px] border border-stone-200">
                          {product.measurementUnit}
                        </span>
                        <span className="text-[11px] text-stone-400 font-mono">
                          /{product.slug}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Active Toggle Switch */}
                  <button
                    onClick={() => handleToggleActive(product)}
                    disabled={togglingActiveId === product._id}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold transition shrink-0 ${
                      product.isActive
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-200 hover:bg-emerald-200'
                        : 'bg-stone-200 text-stone-600 hover:bg-stone-300'
                    }`}
                    title="Click to toggle marketplace discovery"
                  >
                    {product.isActive ? (
                      <>
                        <CheckCircle className="w-3 h-3 text-emerald-600" />
                        <span>Active</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="w-3 h-3 text-stone-500" />
                        <span>Hidden</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Stock Status Indicator Bar */}
                <div className="p-3 rounded-2xl bg-stone-50 border border-stone-200 flex items-center justify-between">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400 block">
                      Current Database Stock
                    </span>
                    <span
                      className={`text-base font-black font-mono ${
                        isOutOfStock ? 'text-red-600' : 'text-stone-900'
                      }`}
                    >
                      {product.stockQuantity} {product.measurementUnit}
                    </span>
                  </div>

                  <span
                    className={`px-2.5 py-1 rounded-xl text-[10px] font-extrabold ${
                      isOutOfStock
                        ? 'bg-red-100 text-red-800 border border-red-200'
                        : product.stockQuantity <= (product.measurementUnit === 'g' ? 500 : 5)
                        ? 'bg-amber-100 text-amber-800 border border-amber-200'
                        : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    }`}
                  >
                    {isOutOfStock
                      ? 'Out of Stock'
                      : product.stockQuantity <= (product.measurementUnit === 'g' ? 500 : 5)
                      ? 'Low Stock Alert'
                      : 'Plentiful'}
                  </span>
                </div>

                {/* Quick Adjustment & Per-Pack Stock Controls */}
                <div className="space-y-2.5">
                  {Array.isArray(product.availableQuantities) && product.availableQuantities.length > 0 && (
                    <div className="space-y-2 p-3 rounded-2xl bg-amber-50/50 border border-amber-200/80">
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-amber-900">
                        Individual Pack-Size Stock (Packs)
                      </span>
                      <div className="space-y-1.5">
                        {product.availableQuantities.map((opt) => {
                          const optKey = String(opt._id || opt.packSizeId || opt.label);
                          const valStr = productPackMap[optKey] ?? '';
                          return (
                            <div
                              key={optKey}
                              className="flex items-center justify-between gap-2 bg-white px-2.5 py-1.5 rounded-xl border border-stone-200"
                            >
                              <span className="text-xs font-extrabold text-stone-800">{opt.label}</span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleAdjustPackStock(product._id, optKey, valStr, -1)}
                                  className="w-6 h-6 rounded-md bg-stone-100 hover:bg-stone-200 text-stone-700 flex items-center justify-center text-xs font-bold"
                                  aria-label={`Decrease ${product.name} ${opt.label} stock`}
                                >
                                  -
                                </button>
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  placeholder="Packs"
                                  value={valStr}
                                  onChange={(e) => handlePackStockChange(product._id, optKey, e.target.value)}
                                  aria-label={`${product.name} ${opt.label} stock`}
                                  className="w-16 px-2 py-1 rounded-lg bg-stone-50 border border-stone-200 text-xs font-mono font-bold text-center text-stone-900"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleAdjustPackStock(product._id, optKey, valStr, 1)}
                                  className="w-6 h-6 rounded-md bg-stone-100 hover:bg-stone-200 text-stone-700 flex items-center justify-center text-xs font-bold"
                                  aria-label={`Increase ${product.name} ${opt.label} stock`}
                                >
                                  +
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handlePackStockChange(product._id, optKey, '0')}
                                  className="px-1.5 py-0.5 rounded bg-red-50 hover:bg-red-100 text-red-700 text-[10px] font-bold"
                                  title={`Mark ${opt.label} out of stock`}
                                >
                                  0
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="text-[11px] font-bold text-stone-500">Quick Steps:</span>
                    <button
                      type="button"
                      onClick={() => handleAdjustStock(product, -deltaStep)}
                      className="px-2 py-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-700 text-[11px] font-bold transition"
                    >
                      -{deltaStep} {product.measurementUnit}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAdjustStock(product, deltaStep)}
                      className="px-2 py-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-700 text-[11px] font-bold transition"
                    >
                      +{deltaStep} {product.measurementUnit}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSetZeroStock(product)}
                      className="px-2 py-1 rounded-lg bg-red-100 hover:bg-red-200 text-red-700 text-[11px] font-bold transition ml-auto"
                      title="Set stock to 0"
                    >
                      Mark 0 Stock
                    </button>
                  </div>

                  {/* Quantity Input & Save Button */}
                  <div className="pt-2 border-t border-stone-100 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-stone-600">
                        {hasPackStockMode ? 'Total Packs:' : 'New Quantity:'}
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={currentVal !== undefined ? currentVal : ''}
                        onChange={(e) => handleStockChange(product._id, e.target.value)}
                        disabled={Object.values(productPackMap).some((v) => String(v).trim() !== '')}
                        className="w-24 px-3 py-1.5 rounded-xl bg-stone-50 border border-stone-200 text-xs font-mono font-bold text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-60"
                      />
                      <span className="text-xs font-mono font-bold text-stone-500">
                        {hasPackStockMode ? 'packs' : product.measurementUnit}
                      </span>
                    </div>

                    <button
                      onClick={() => handleSaveStock(product)}
                      disabled={savingId === product._id || !hasChanged}
                      className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition shadow-xs ${
                        hasChanged
                          ? 'bg-amber-600 hover:bg-amber-700 text-white animate-pulse'
                          : 'bg-stone-100 text-stone-400 cursor-not-allowed'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{savingId === product._id ? 'Saving...' : 'Save Stock'}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Verified WhatsApp Order Acceptance -> Atomic Stock Deduction Panel */}
      <div className="bg-white rounded-3xl border border-stone-200/90 p-5 sm:p-6 shadow-2xs space-y-4">
        <div>
          <h2 className="text-base font-display font-black text-stone-900">
            Confirm Verified WhatsApp Order &amp; Deduct Stock
          </h2>
          <p className="text-xs text-stone-500 mt-0.5">
            Opening WhatsApp on checkout never deducts inventory automatically. Once you verify an order on WhatsApp, record its unique Order Reference here to deduct stock atomically (duplicate references are blocked).
          </p>
        </div>

        <form onSubmit={handleDeductAcceptedOrder} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-3">
            <label className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
              Order Reference *
            </label>
            <input
              type="text"
              value={orderRefInput}
              onChange={(e) => setOrderRefInput(e.target.value)}
              placeholder="e.g. WA-1042"
              className="w-full px-3 py-2 rounded-xl bg-stone-50 border border-stone-200 text-xs font-mono font-bold text-stone-900"
            />
          </div>

          <div className="sm:col-span-4">
            <label className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
              Pickle Product *
            </label>
            <select
              value={deductProductId}
              onChange={(e) => {
                const nextProdId = e.target.value;
                setDeductProductId(nextProdId);
                const found = products.find((p) => p._id === nextProdId);
                const firstOpt = found?.availableQuantities?.[0];
                setDeductPackId(firstOpt ? String(firstOpt._id || firstOpt.packSizeId || '') : '');
              }}
              className="w-full px-3 py-2 rounded-xl bg-stone-50 border border-stone-200 text-xs font-bold text-stone-900"
            >
              <option value="">Select product...</option>
              {products.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
              Pack Size
            </label>
            <select
              value={deductPackId}
              onChange={(e) => setDeductPackId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-stone-50 border border-stone-200 text-xs font-bold text-stone-900"
            >
              {(products.find((p) => p._id === deductProductId)?.availableQuantities || []).map((opt) => (
                <option key={opt._id || opt.label} value={String(opt._id || opt.packSizeId || '')}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-1">
            <label className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
              Packs
            </label>
            <input
              type="number"
              min="1"
              step="1"
              value={deductPacksCount}
              onChange={(e) => setDeductPacksCount(e.target.value)}
              className="w-full px-2.5 py-2 rounded-xl bg-stone-50 border border-stone-200 text-xs font-mono font-bold text-stone-900"
            />
          </div>

          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={deductingOrder}
              className="w-full px-4 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 disabled:opacity-50 text-white text-xs font-bold transition"
            >
              {deductingOrder ? 'Deducting...' : 'Deduct Stock'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
