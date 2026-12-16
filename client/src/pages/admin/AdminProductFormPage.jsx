import React, { useState, useEffect } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { api, resolveAssetUrl } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import {
  Upload,
  ChevronLeft,
  Save,
  Image as ImageIcon,
  DollarSign,
  Layers,
  Sparkles,
  Info,
  Scale,
  Plus,
  Trash2
} from 'lucide-react';
import { formatCurrency } from '../../utils/pricing.js';

const PRESET_PACKS_BY_UNIT = {
  kg: ['250 g', '500 g', '1 kg', '2 kg'],
  g: ['100 g', '250 g', '500 g', '1 kg'],
  piece: ['1 piece', '2 pieces', '5 pieces']
};

export const AdminProductFormPage = () => {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { success, error } = useToast();

  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(isEdit);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [measurementUnit, setMeasurementUnit] = useState('kg');
  const [stockQuantity, setStockQuantity] = useState('10');
  const [isActive, setIsActive] = useState(true);
  const [isLegacyProduct, setIsLegacyProduct] = useState(false);

  // Admin-configured predefined pack sizes, prices, and optional per-pack stock
  const [availableQuantities, setAvailableQuantities] = useState([
    { label: '250 g', price: '', stock: '' },
    { label: '500 g', price: '', stock: '' },
    { label: '1 kg', price: '', stock: '' }
  ]);

  // Image handling: File upload or existing URL
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState('');

  const handleUnitChange = (unit) => {
    setMeasurementUnit(unit);
    if (!isEdit) {
      const hasAnyPrice = availableQuantities.some((opt) => String(opt.price || '').trim() !== '');
      if (!hasAnyPrice) {
        if (unit === 'kg') {
          setAvailableQuantities([
            { label: '250 g', price: '', stock: '' },
            { label: '500 g', price: '', stock: '' },
            { label: '1 kg', price: '', stock: '' }
          ]);
        } else if (unit === 'g') {
          setAvailableQuantities([
            { label: '100 g', price: '', stock: '' },
            { label: '250 g', price: '', stock: '' },
            { label: '500 g', price: '', stock: '' }
          ]);
        } else {
          setAvailableQuantities([{ label: '1 piece', price: '', stock: '' }]);
        }
      }
    }
  };

  useEffect(() => {
    if (isEdit) {
      const loadProduct = async () => {
        try {
          setFetching(true);
          const data = await api.getAdminProductById(id);
          if (data.success && data.product) {
            const p = data.product;
            setName(p.name || '');
            setDescription(p.description || '');
            setMeasurementUnit(p.measurementUnit || 'kg');
            setStockQuantity((p.stockQuantity !== undefined ? p.stockQuantity : 0).toString());
            setIsActive(p.isActive !== false);
            setImagePreview(p.imageUrl || '');

            if (Array.isArray(p.availableQuantities) && p.availableQuantities.length > 0) {
              setAvailableQuantities(
                p.availableQuantities.map((opt) => ({
                  _id: opt._id,
                  label: opt.label || '',
                  price: opt.price !== undefined ? String(opt.price) : '',
                  stock: opt.stock !== null && opt.stock !== undefined ? String(opt.stock) : ''
                }))
              );
              setIsLegacyProduct(false);
            } else {
              const fallbackLabel =
                p.priceBasisUnit ||
                (p.priceBasis > 1
                  ? `${p.priceBasis} ${p.measurementUnit}`
                  : `1 ${p.measurementUnit || 'kg'}`);
              setAvailableQuantities([
                {
                  label: fallbackLabel,
                  price: p.price !== undefined && p.price !== null ? String(p.price) : '',
                  stock: ''
                }
              ]);
              setIsLegacyProduct(true);
            }
          }
        } catch (err) {
          error(err.message || 'Could not load product details from database.');
          navigate('/admin/products');
        } finally {
          setFetching(false);
        }
      };
      loadProduct();
    }
  }, [id, isEdit]);

  const handleImageChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/jpg'].includes(file.type)) {
        error('Please select a valid image file (JPEG, PNG, or WebP).');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        error('Image size must be under 5MB.');
        return;
      }
      setImageFile(file);
      setImagePreview(URL.createObjectURL(file));
    }
  };

  const handleOptionChange = (index, field, value) => {
    setAvailableQuantities((prev) =>
      prev.map((opt, idx) => (idx === index ? { ...opt, [field]: value } : opt))
    );
  };

  const handleAddOption = (presetLabel = '') => {
    if (presetLabel) {
      const exists = availableQuantities.some(
        (opt) => opt.label.trim().toLowerCase() === presetLabel.toLowerCase()
      );
      if (exists) {
        error(`"${presetLabel}" is already in the list.`);
        return;
      }
    }
    setAvailableQuantities((prev) => [...prev, { label: presetLabel, price: '', stock: '' }]);
  };

  const handleRemoveOption = (index) => {
    if (availableQuantities.length <= 1) {
      error('At least one purchase quantity option is required.');
      return;
    }
    setAvailableQuantities((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!name.trim()) {
      error('Product name is required.');
      return;
    }

    if (!Array.isArray(availableQuantities) || availableQuantities.length === 0) {
      error('Please configure at least one predefined purchase quantity option.');
      return;
    }

    const cleanedOptions = [];
    const seenLabels = new Set();

    for (let i = 0; i < availableQuantities.length; i++) {
      const opt = availableQuantities[i];
      const label = String(opt.label || '').trim();
      const parsedOptPrice = parseFloat(opt.price);

      if (!label) {
        error(`Please enter a pack quantity label for option #${i + 1} (e.g. 250 g, 500 g, 1 kg).`);
        return;
      }

      if (isNaN(parsedOptPrice) || parsedOptPrice <= 0) {
        error(`Please enter a valid price greater than ₹0 for "${label}".`);
        return;
      }

      const key = label.toLowerCase();
      if (seenLabels.has(key)) {
        error(`Duplicate quantity option "${label}" found. Each pack option must be unique.`);
        return;
      }
      seenLabels.add(key);

      const entry = {
        label,
        price: Math.round(parsedOptPrice * 100) / 100
      };
      if (opt.stock !== undefined && opt.stock !== null && String(opt.stock).trim() !== '') {
        const parsedPackStock = Number(opt.stock);
        if (!Number.isFinite(parsedPackStock) || parsedPackStock < 0 || !Number.isInteger(parsedPackStock)) {
          error(`Pack stock for "${label}" must be a whole non-negative number of packs.`);
          return;
        }
        entry.stock = Math.floor(parsedPackStock);
      } else {
        entry.stock = null;
      }
      if (opt._id) entry._id = opt._id;
      cleanedOptions.push(entry);
    }

    const hasAnyExplicitPackStock = cleanedOptions.some(
      (opt) => opt.stock !== null && opt.stock !== undefined
    );
    const allExplicitPackStock = cleanedOptions.every(
      (opt) => opt.stock !== null && opt.stock !== undefined
    );
    const parsedStock = allExplicitPackStock
      ? cleanedOptions.reduce((sum, opt) => sum + (opt.stock || 0), 0)
      : parseFloat(stockQuantity);
    if (!hasAnyExplicitPackStock && (isNaN(parsedStock) || parsedStock < 0)) {
      error('Stock quantity cannot be negative.');
      return;
    }
    const safeStockQty = isNaN(parsedStock) || parsedStock < 0 ? 0 : parsedStock;

    if (!isEdit && !imageFile && !imagePreview) {
      error('Product image is required.');
      return;
    }

    try {
      setLoading(true);

      const baseOption = cleanedOptions[0];
      const formData = new FormData();
      formData.append('name', name.trim());
      formData.append('description', description.trim());
      formData.append('measurementUnit', measurementUnit);
      formData.append('price', baseOption.price.toString());
      formData.append('priceBasis', '1');
      formData.append('priceBasisUnit', baseOption.label);
      formData.append('availableQuantities', JSON.stringify(cleanedOptions));
      formData.append('stockQuantity', safeStockQty.toString());
      formData.append('minPurchaseQty', '1');
      formData.append('purchaseIncrement', '1');
      formData.append('isActive', isActive);

      if (imageFile) {
        formData.append('image', imageFile);
      } else if (imagePreview) {
        formData.append('imageUrl', imagePreview);
      }

      let res;
      if (isEdit) {
        res = await api.updateProduct(id, formData);
      } else {
        res = await api.createProduct(formData);
      }

      if (res.success) {
        success(
          isEdit
            ? `Changes to "${name.trim()}" saved to MongoDB successfully!`
            : `New pickle product "${name.trim()}" created successfully!`
        );
        navigate('/admin/products');
      }
    } catch (err) {
      error(err.message || 'Failed to save product changes to database.');
    } finally {
      setLoading(false);
    }
  };

  if (fetching) {
    return (
      <div className="py-24 text-center text-xs text-stone-400">
        <div className="w-8 h-8 border-2 border-amber-600 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
        <span>Retrieving product details from MongoDB...</span>
      </div>
    );
  }

  const presetChips = PRESET_PACKS_BY_UNIT[measurementUnit] || PRESET_PACKS_BY_UNIT.kg;
  const previewOptions = availableQuantities.filter(
    (o) => String(o.label || '').trim() && parseFloat(o.price) > 0
  );

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Back Link */}
      <Link
        to="/admin/products"
        className="inline-flex items-center gap-1.5 text-xs font-bold text-stone-500 hover:text-amber-800 transition"
      >
        <ChevronLeft className="w-4 h-4" />
        <span>Back to Products Catalog</span>
      </Link>

      {/* Main Form Container */}
      <div className="bg-white rounded-3xl border border-stone-200/90 shadow-2xs overflow-hidden">
        {/* Header Banner */}
        <div className="p-6 sm:p-8 bg-gradient-to-r from-stone-900 via-amber-950 to-stone-900 text-white border-b border-stone-800">
          <div className="flex items-center gap-3 mb-2">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500/30 text-amber-300 border border-amber-400/30 uppercase tracking-wider">
              {isEdit ? 'Product Editor' : 'New Catalog Item'}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-display font-black text-white tracking-tight">
            {isEdit ? `Edit Product: ${name || 'Pickle Item'}` : 'Add New South Indian Pickle'}
          </h1>
          <p className="text-xs text-stone-300 mt-1">
            Configure predefined pack sizes, prices in rupees, stock quantities, and marketplace visibility.
          </p>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 sm:p-8 space-y-6">
          {/* Section 1: Basic Information */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 pb-2 border-b border-stone-100 text-stone-900 font-bold text-sm">
              <Sparkles className="w-4 h-4 text-amber-600" />
              <span>General Information</span>
            </div>

            <div>
              <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1.5">
                Product Name *
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Traditional Avakaya Mango Pickle"
                required
                className="w-full px-4 py-2.5 rounded-xl bg-stone-50 border border-stone-200 text-sm font-semibold text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1.5">
                Description & Ingredients
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe pickle varieties, oil types (e.g. cold-pressed gingelly oil), spices, and taste notes..."
                rows={3}
                className="w-full px-4 py-2.5 rounded-xl bg-stone-50 border border-stone-200 text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-500 leading-relaxed"
              />
            </div>
          </div>

          {/* Section 2: Media & Imagery */}
          <div className="space-y-4 pt-2">
            <div className="flex items-center gap-2 pb-2 border-b border-stone-100 text-stone-900 font-bold text-sm">
              <ImageIcon className="w-4 h-4 text-amber-600" />
              <span>Product Photography</span>
            </div>

            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 p-4 rounded-2xl bg-stone-50 border border-stone-200">
              {imagePreview ? (
                <img
                  src={resolveAssetUrl(imagePreview)}
                  alt="Preview"
                  className="w-24 h-24 rounded-2xl object-cover bg-stone-100 border border-stone-300 shrink-0 shadow-sm"
                />
              ) : (
                <div className="w-24 h-24 rounded-2xl bg-stone-200/70 border border-dashed border-stone-300 flex items-center justify-center text-stone-400 shrink-0">
                  <ImageIcon className="w-8 h-8" />
                </div>
              )}

              <div className="flex-1 space-y-2">
                <input
                  type="file"
                  id="productImageUpload"
                  accept="image/png, image/jpeg, image/webp"
                  onChange={handleImageChange}
                  className="hidden"
                />
                <label
                  htmlFor="productImageUpload"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-stone-100 text-stone-700 border border-stone-200 text-xs font-bold cursor-pointer transition shadow-2xs"
                >
                  <Upload className="w-4 h-4 text-amber-700" />
                  <span>{imagePreview ? 'Replace Image' : 'Choose Pickle Photo'}</span>
                </label>
                <p className="text-[11px] text-stone-500">
                  Supported: JPEG, PNG, WebP (under 5MB). High-resolution authentic food imagery is recommended.
                </p>
              </div>
            </div>
          </div>

          {/* Section 3: Measurement Unit Selector */}
          <div className="space-y-4 pt-2">
            <div className="flex items-center gap-2 pb-2 border-b border-stone-100 text-stone-900 font-bold text-sm">
              <Scale className="w-4 h-4 text-amber-600" />
              <span>Base Inventory Unit</span>
            </div>

            <div>
              <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1.5">
                Stock Measurement Unit *
              </label>
              <div className="grid grid-cols-3 gap-3">
                {[
                  { id: 'kg', label: 'Kilograms', sub: '(e.g. 1 kg)' },
                  { id: 'g', label: 'Grams', sub: '(e.g. 250 g, 500 g)' },
                  { id: 'piece', label: 'Piece / Jar', sub: '(e.g. 1 piece)' }
                ].map((u) => (
                  <button
                    type="button"
                    key={u.id}
                    onClick={() => handleUnitChange(u.id)}
                    className={`p-3 rounded-2xl text-xs font-bold border transition text-left ${
                      measurementUnit === u.id
                        ? 'bg-amber-600 text-white border-amber-600 shadow-md shadow-amber-950/20'
                        : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                    }`}
                  >
                    <div className="font-extrabold">{u.label}</div>
                    <div
                      className={`text-[10px] mt-0.5 ${
                        measurementUnit === u.id ? 'text-amber-100' : 'text-stone-400'
                      }`}
                    >
                      {u.sub}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Section 4: Admin-Controlled Available Purchase Quantities */}
          <div className="space-y-4 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-stone-100">
              <div className="flex items-center gap-2 text-stone-900 font-bold text-sm">
                <DollarSign className="w-4 h-4 text-amber-600" />
                <span>Available Purchase Quantities & Pack Prices *</span>
              </div>
              <button
                type="button"
                onClick={() => handleAddOption('')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-xs transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Quantity Option</span>
              </button>
            </div>

            {isLegacyProduct && (
              <div className="p-3 rounded-2xl bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-start gap-2">
                <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                <span>
                  This existing product did not have predefined pack sizes saved yet. Its current price is pre-filled below — add more pack sizes (e.g. 250 g, 500 g, 1 kg) and click Save to store them.
                </span>
              </div>
            )}

            <p className="text-xs text-stone-500">
              Customers can ONLY select from the pack sizes configured here — manual quantity typing is disabled on the storefront.
            </p>

            {/* Quick-Add Presets */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-stone-400 uppercase tracking-wider mr-1">
                Quick Add:
              </span>
              {presetChips.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleAddOption(preset)}
                  className="px-2.5 py-1 rounded-lg bg-stone-100 hover:bg-amber-100 text-stone-700 hover:text-amber-900 border border-stone-200 text-[11px] font-bold transition"
                >
                  + {preset}
                </button>
              ))}
            </div>

            {/* Dynamic Pack Options List */}
            <div className="space-y-2.5">
              {availableQuantities.map((option, idx) => (
                <div
                  key={option._id || `opt-${idx}`}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center p-3 rounded-2xl bg-stone-50 border border-stone-200"
                >
                  <div className="sm:col-span-4">
                    <label className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
                      Pack Size / Quantity #{idx + 1} *
                    </label>
                    <input
                      type="text"
                      value={option.label}
                      onChange={(e) => handleOptionChange(idx, 'label', e.target.value)}
                      placeholder="e.g. 250 g, 500 g, 1 kg, 2 kg"
                      required
                      aria-label={`Pack size ${idx + 1}`}
                      className="w-full px-3.5 py-2 rounded-xl bg-white border border-stone-200 text-sm font-bold text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
                      Price per Pack (₹ INR) *
                    </label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400 font-bold text-sm">
                        ₹
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={option.price}
                        onChange={(e) => handleOptionChange(idx, 'price', e.target.value)}
                        placeholder="e.g. 150"
                        required
                        aria-label={`Pack price ${idx + 1}`}
                        className="w-full pl-7 pr-3.5 py-2 rounded-xl bg-white border border-stone-200 text-sm font-bold font-mono text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                    </div>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1">
                      Pack Stock (Packs)
                    </label>
                    <input
                      type="number"
                      step="1"
                      min="0"
                      value={option.stock ?? ''}
                      onChange={(e) => handleOptionChange(idx, 'stock', e.target.value)}
                      placeholder="e.g. 10"
                      aria-label={`Pack stock ${idx + 1}`}
                      className="w-full px-3.5 py-2 rounded-xl bg-white border border-stone-200 text-sm font-bold font-mono text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                  </div>

                  <div className="sm:col-span-1 flex justify-end sm:pt-4">
                    <button
                      type="button"
                      onClick={() => handleRemoveOption(idx)}
                      disabled={availableQuantities.length <= 1}
                      className="p-2 text-stone-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-30 rounded-xl transition"
                      title="Remove option"
                      aria-label={`Remove pack option ${idx + 1}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Live Customer Preview */}
            <div className="p-4 rounded-2xl bg-amber-50/80 border border-amber-200 text-stone-800 text-xs space-y-2">
              <div className="flex items-center gap-1.5 text-amber-900 font-bold text-[11px] uppercase tracking-wider">
                <Info className="w-3.5 h-3.5 text-amber-700" />
                <span>Customer Storefront Preview (Select Pack Size)</span>
              </div>
              {previewOptions.length > 0 ? (
                <div className="flex flex-wrap gap-2 pt-1">
                  {previewOptions.map((opt, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-amber-300 font-bold text-stone-900 shadow-2xs"
                    >
                      <span>{opt.label}</span>
                      <span className="text-amber-700">– {formatCurrency(opt.price)}</span>
                      {opt.stock !== '' && opt.stock !== undefined && opt.stock !== null && (
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded-md ${
                            Number(opt.stock) <= 0
                              ? 'bg-red-100 text-red-700'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {Number(opt.stock) <= 0 ? 'Out of stock' : `${opt.stock} packs`}
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-stone-500 italic">
                  Enter pack sizes and prices above to preview customer options.
                </p>
              )}
            </div>
          </div>

          {/* Section 5: Available Stock */}
          <div className="space-y-4 pt-2">
            <div className="flex items-center gap-2 pb-2 border-b border-stone-100 text-stone-900 font-bold text-sm">
              <Layers className="w-4 h-4 text-amber-600" />
              <span>Kitchen Stock Inventory</span>
            </div>

            <div>
              <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1.5">
                Available Stock ({measurementUnit}) *
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={stockQuantity}
                onChange={(e) => setStockQuantity(e.target.value)}
                placeholder="e.g. 50"
                required
                className="w-full sm:w-1/2 px-4 py-2.5 rounded-xl bg-stone-50 border border-stone-200 text-sm font-bold text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono"
              />
              <p className="text-[10px] text-stone-400 mt-1">
                Set to 0 to automatically mark this pickle Out of Stock on the storefront.
              </p>
            </div>
          </div>

          {/* Section 6: Marketplace Visibility */}
          <div className="pt-2">
            <div className="p-4 rounded-2xl bg-stone-50 border border-stone-200 flex items-center justify-between">
              <div>
                <h4 className="font-bold text-stone-900 text-xs">
                  Marketplace Status
                </h4>
                <p className="text-[11px] text-stone-500 mt-0.5">
                  When enabled, customers can discover and purchase this pickle on the storefront.
                </p>
              </div>

              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-stone-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-stone-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
                <span className="ml-2.5 text-xs font-bold text-stone-700">
                  {isActive ? 'Active' : 'Hidden'}
                </span>
              </label>
            </div>
          </div>

          {/* Form Actions Footer */}
          <div className="pt-4 border-t border-stone-100 flex items-center justify-end gap-3">
            <Link
              to="/admin/products"
              className="px-5 py-2.5 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 text-xs font-bold transition"
            >
              Cancel
            </Link>

            <button
              type="submit"
              disabled={loading}
              className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-gradient-to-r from-amber-600 to-amber-700 hover:from-amber-700 hover:to-amber-800 disabled:opacity-50 text-white text-xs font-bold shadow-md shadow-amber-950/20 border border-amber-500/30 transition active:scale-[0.99]"
            >
              <Save className="w-4 h-4" />
              <span>
                {loading
                  ? 'Saving to MongoDB...'
                  : isEdit
                  ? 'Update Product & Save to Database'
                  : 'Create Pickle Product'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
