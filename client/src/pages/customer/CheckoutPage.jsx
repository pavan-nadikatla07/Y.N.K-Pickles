import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useCart } from '../../context/CartContext.jsx';
import { api } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import {
  User,
  Phone,
  MapPin,
  MessageCircle,
  ExternalLink,
  ChevronLeft,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Compass,
  Truck,
  Copy,
  Check,
  ShoppingBag,
  Edit3
} from 'lucide-react';
import { formatCurrency } from '../../utils/pricing.js';
import {
  buildWhatsAppOrderMessage,
  createWhatsAppUrl,
  normalizeWhatsAppNumber
} from '../../utils/whatsapp.js';
import {
  isGoogleMapsConfigured,
  loadGoogleMapsScript,
  reverseGeocodeCoordinates
} from '../../utils/googleMapsLoader.js';
import { isValidCustomerPhone } from '../../utils/cart.js';

export const CheckoutPage = () => {
  const { cart, itemCount, grandTotal, hasIssues, issues, clearCart, refreshCart } = useCart();
  const { error: toastError, success: toastSuccess } = useToast();
  const navigate = useNavigate();

  // Official Business WhatsApp Number from backend settings
  const [destinationNumber, setDestinationNumber] = useState('');
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [settingsError, setSettingsError] = useState(null);

  // Guest Customer Checkout Form State
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  // Delivery Address Mode & Verification State (GPS is primary; manual is secondary fallback)
  const [addressMode, setAddressMode] = useState('none'); // none | gps | manual
  const [addressConfirmed, setAddressConfirmed] = useState(false);
  const [isEditingAddress, setIsEditingAddress] = useState(false);

  // Live GPS Coordinates, Reverse Geocoding & Tanuku Circle Logistics Quote
  const gpsRequestIdRef = useRef(0);
  const userInteractedWithAddressRef = useRef(false);
  const inFlightLogisticsRef = useRef(null);
  const isSubmittingRef = useRef(false);
  const [gpsCoords, setGpsCoords] = useState(null);
  const [gpsResolvedAddress, setGpsResolvedAddress] = useState('');
  const [gpsStatus, setGpsStatus] = useState('idle'); // idle | locating | success | error
  const [resolvingAddress, setResolvingAddress] = useState(false);
  const [gpsRefining, setGpsRefining] = useState(false);
  const [gpsError, setGpsError] = useState('');
  const [gpsWarning, setGpsWarning] = useState('');
  const [logisticsData, setLogisticsData] = useState(null);
  const [loadingLogistics, setLoadingLogistics] = useState(false);

  // Order Submission & Completion Modal State
  const [validatingOrder, setValidatingOrder] = useState(false);
  const [orderError, setOrderError] = useState('');
  const [showCompletionModal, setShowCompletionModal] = useState(false);
  const [whatsAppOpenBlocked, setWhatsAppOpenBlocked] = useState(false);
  const [generatedWhatsAppUrl, setGeneratedWhatsAppUrl] = useState('');
  const [generatedMessage, setGeneratedMessage] = useState('');
  const [copiedMessage, setCopiedMessage] = useState(false);

  const fetchWhatsAppNumber = async () => {
    try {
      setLoadingSettings(true);
      setSettingsError(null);

      let data;
      try {
        data = await api.getWhatsAppNumber();
      } catch (firstErr) {
        const isTransient =
          firstErr?.status === 502 || firstErr?.status === 503 || firstErr?.name === 'TypeError';
        if (isTransient) {
          await new Promise((r) => setTimeout(r, 150));
          data = await api.getWhatsAppNumber();
        } else {
          throw firstErr;
        }
      }

      const normalizedNum = normalizeWhatsAppNumber(data?.whatsappNumber);
      if (data?.success && normalizedNum) {
        setDestinationNumber(normalizedNum);
        return normalizedNum;
      }

      setDestinationNumber('');
      setSettingsError(
        'Store WhatsApp number is currently unconfigured or invalid. Please retry shortly.'
      );
      return '';
    } catch (err) {
      setSettingsError('Failed to fetch store WhatsApp number: ' + err.message);
      return '';
    } finally {
      setLoadingSettings(false);
    }
  };

  useEffect(() => {
    fetchWhatsAppNumber();
    refreshCart();
  }, [refreshCart]);

  const resolveGpsCoordinatesAsync = async (lat, lng, reqId, isRefinement = false) => {
    // Run reverse geocoding AND logistics quote concurrently instead of waiting sequentially
    if (!isRefinement || !userInteractedWithAddressRef.current) {
      setResolvingAddress(true);
    }
    setLoadingLogistics(true);

    const geocodePromise = reverseGeocodeCoordinates(lat, lng).catch(() => null);
    const logisticsPromise = api
      .getLogisticsQuote(lat, lng, '')
      .then((quote) => (quote?.success ? quote : null))
      .catch(() => null);
    inFlightLogisticsRef.current = logisticsPromise;

    const geocoded = await geocodePromise;
    if (reqId !== gpsRequestIdRef.current) return;

    const geocodeSucceeded = Boolean(
      geocoded &&
        geocoded.source !== 'coordinates' &&
        geocoded.formattedAddress &&
        geocoded.formattedAddress.trim().length >= 5
    );

    if (!isRefinement || !userInteractedWithAddressRef.current) {
      if (geocodeSucceeded) {
        const resolvedAddr = geocoded.formattedAddress.trim();
        setGpsResolvedAddress(resolvedAddr);
        setDeliveryAddress(resolvedAddr);
        setIsEditingAddress(false);
        setGpsWarning('');
      } else {
        // Never use a fake or guessed address if geocoding fails
        setGpsResolvedAddress('');
        setDeliveryAddress('');
        setIsEditingAddress(true);
        setGpsWarning(
          'GPS coordinates captured, but automatic address lookup failed. Please type your house/street address below and confirm.'
        );
      }
      setResolvingAddress(false);
    }

    const quote = await logisticsPromise;
    if (reqId !== gpsRequestIdRef.current) return;
    if (quote) {
      setLogisticsData(quote);
    } else if (!isRefinement) {
      setLogisticsData(null);
    }
    setLoadingLogistics(false);
  };

  const applyGpsFailure = (err, reqId) => {
    if (reqId !== gpsRequestIdRef.current) return;
    let msg =
      'GPS location is currently unavailable on your device. Please enter your delivery address manually.';
    if (err && (err.code === 1 || err.code === err.PERMISSION_DENIED)) {
      msg =
        'Location permission was denied. You can retry after allowing location access or enter your delivery address manually.';
    } else if (err && (err.code === 2 || err.code === err.POSITION_UNAVAILABLE)) {
      msg =
        'GPS location is currently unavailable. Please enter your delivery address manually.';
    } else if (err && (err.code === 3 || err.code === err.TIMEOUT)) {
      msg =
        'GPS location request timed out. Please try again or enter your delivery address manually.';
    }
    setGpsCoords(null);
    setGpsResolvedAddress('');
    setResolvingAddress(false);
    setGpsRefining(false);
    setGpsStatus('error');
    setGpsError(msg);
  };

  // Primary Address Option: Fast two-stage Live GPS Detection (explicit customer click only)
  const handleDetectGps = () => {
    if (gpsStatus === 'locating') return;

    const reqId = ++gpsRequestIdRef.current;
    userInteractedWithAddressRef.current = false;
    inFlightLogisticsRef.current = null;

    // Keep GPS and manual addresses completely separate
    setAddressMode('gps');
    setAddressConfirmed(false);
    setIsEditingAddress(false);
    setDeliveryAddress('');
    setGpsCoords(null);
    setGpsResolvedAddress('');
    setResolvingAddress(false);
    setGpsRefining(false);
    setGpsError('');
    setGpsWarning('');
    setOrderError('');
    setLogisticsData(null);
    setFieldErrors((prev) => ({ ...prev, deliveryAddress: undefined }));

    if (!navigator.geolocation) {
      setGpsStatus('error');
      setGpsError(
        'Your browser or device does not support GPS location. Please enter your delivery address manually.'
      );
      return;
    }

    setGpsStatus('locating');

    // Warm up Google Maps script in parallel with GPS acquisition (never blocks location fix)
    if (
      isGoogleMapsConfigured() &&
      !(window.google && window.google.maps && window.google.maps.Geocoder)
    ) {
      loadGoogleMapsScript(2500).catch(() => {});
    }

    const handlePositionSuccess = (position, isRefinement = false) => {
      if (reqId !== gpsRequestIdRef.current) return;

      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      const accuracy = typeof position.coords.accuracy === 'number' ? position.coords.accuracy : null;
      const ageMs = position.timestamp ? Math.max(0, Date.now() - position.timestamp) : 0;
      const needsFreshRefinement =
        !isRefinement && (ageMs > 15000 || (accuracy !== null && accuracy > 150));

      setGpsCoords({ lat, lng });
      setGpsStatus('success');
      if (isRefinement) {
        setGpsRefining(false);
      }

      resolveGpsCoordinatesAsync(lat, lng, reqId, isRefinement);

      // If initial fix came from an older browser cache or coarse cell tower, fetch a fresh
      // high-accuracy GPS update in the background without blocking the UI
      if (needsFreshRefinement) {
        setGpsRefining(true);
        navigator.geolocation.getCurrentPosition(
          (freshPos) => {
            if (reqId !== gpsRequestIdRef.current) return;
            setGpsRefining(false);
            if (!userInteractedWithAddressRef.current) {
              const fLat = freshPos.coords.latitude;
              const fLng = freshPos.coords.longitude;
              setGpsCoords({ lat: fLat, lng: fLng });
              resolveGpsCoordinatesAsync(fLat, fLng, reqId, true);
            }
          },
          () => {
            if (reqId === gpsRequestIdRef.current) {
              setGpsRefining(false);
            }
          },
          {
            enableHighAccuracy: true,
            timeout: 6000,
            maximumAge: 0
          }
        );
      }
    };

    // Stage 1: Fast cached/network-assisted location (<1s typical response)
    navigator.geolocation.getCurrentPosition(
      (pos) => handlePositionSuccess(pos, false),
      (err) => {
        if (reqId !== gpsRequestIdRef.current) return;
        // Stop immediately on Permission Denied
        if (err && (err.code === 1 || err.code === err.PERMISSION_DENIED)) {
          applyGpsFailure(err, reqId);
          return;
        }
        // Stage 2: High-accuracy fallback if fast fix unavailable/timed out
        navigator.geolocation.getCurrentPosition(
          (pos2) => handlePositionSuccess(pos2, false),
          (err2) => applyGpsFailure(err2, reqId),
          {
            enableHighAccuracy: true,
            timeout: 6000,
            maximumAge: 0
          }
        );
      },
      {
        enableHighAccuracy: false,
        timeout: 4500,
        maximumAge: 60000
      }
    );
  };

  // Secondary Address Option: Switch cleanly to manual entry without mixing any GPS state
  const handleSelectManualMode = () => {
    gpsRequestIdRef.current += 1;
    userInteractedWithAddressRef.current = true;
    inFlightLogisticsRef.current = null;
    if (addressMode === 'gps') {
      setDeliveryAddress('');
    }
    setAddressMode('manual');
    setAddressConfirmed(false);
    setIsEditingAddress(true);
    setGpsCoords(null);
    setGpsResolvedAddress('');
    setResolvingAddress(false);
    setGpsRefining(false);
    setGpsStatus('idle');
    setGpsError('');
    setGpsWarning('');
    setOrderError('');
    setLogisticsData(null);
    setFieldErrors((prev) => ({ ...prev, deliveryAddress: undefined }));
  };

  const handleConfirmAddress = () => {
    const trimmed = deliveryAddress.trim();
    if (!trimmed || trimmed.length < 5) {
      setFieldErrors((prev) => ({
        ...prev,
        deliveryAddress:
          'Please enter a complete delivery address (minimum 5 characters) before confirming.'
      }));
      return;
    }
    userInteractedWithAddressRef.current = true;
    setDeliveryAddress(trimmed);
    setAddressConfirmed(true);
    setIsEditingAddress(false);
    setOrderError('');
    setFieldErrors((prev) => ({ ...prev, deliveryAddress: undefined }));
  };

  // Validate required guest checkout fields
  const validateForm = () => {
    const errors = {};
    if (!customerName.trim() || customerName.trim().length < 2) {
      errors.customerName = 'Please enter your full name.';
    }
    if (!customerPhone.trim() || !isValidCustomerPhone(customerPhone)) {
      errors.customerPhone = 'Please enter a valid 10-digit mobile number.';
    }
    if (addressMode === 'none' || !deliveryAddress.trim() || deliveryAddress.trim().length < 5) {
      errors.deliveryAddress =
        'Please use Live GPS Location or enter your complete delivery address.';
    } else if (!addressConfirmed) {
      errors.deliveryAddress =
        'Please confirm your delivery address before placing your order.';
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleCopyMessage = async () => {
    if (!generatedMessage) return;
    try {
      await navigator.clipboard.writeText(generatedMessage);
      setCopiedMessage(true);
      toastSuccess('Order message copied! Paste it into WhatsApp to send.');
      setTimeout(() => setCopiedMessage(false), 2500);
    } catch {
      toastError('Could not copy automatically. Please select and copy the message manually.');
    }
  };

  // Validate fields, enforce backend DB pack/price recalculation, and open WhatsApp
  const handlePlaceOrder = async (e) => {
    e.preventDefault();

    if (isSubmittingRef.current || validatingOrder) {
      return;
    }

    setOrderError('');

    if (!validateForm()) {
      const errMsg = 'Please complete and confirm all required delivery details.';
      setOrderError(errMsg);
      toastError(errMsg);
      return;
    }

    isSubmittingRef.current = true;
    try {
      setValidatingOrder(true);

      // Retrieve latest store WhatsApp number if missing (handles transient initial load drops cleanly)
      let storeWhatsApp = normalizeWhatsAppNumber(destinationNumber);
      if (!storeWhatsApp) {
        storeWhatsApp = await fetchWhatsAppNumber();
      }
      if (!storeWhatsApp) {
        const msg =
          'Store WhatsApp number is currently unavailable. Please tap retry or try again in a moment.';
        setOrderError(msg);
        toastError(msg);
        return;
      }

      // Authoritative backend validation: recalculates all prices, pack options, and totals from MongoDB
      const latestCart = await refreshCart({ throwOnError: true });

      if (!latestCart || latestCart.items.length === 0) {
        const msg = 'Your cart is empty. Please add products before placing an order.';
        setOrderError(msg);
        toastError(msg);
        navigate('/');
        return;
      }

      if (latestCart.hasIssues) {
        const msg =
          latestCart.issues?.[0] ||
          'Some items in your cart have stock or pack-size updates. Please review your cart.';
        setOrderError(msg);
        toastError(msg);
        navigate('/cart');
        return;
      }

      // Ensure active logistics calculation finishes before computing Grand Total (bounded wait)
      let activeLogistics = logisticsData;
      if (addressMode === 'gps' && gpsCoords && !activeLogistics && inFlightLogisticsRef.current) {
        try {
          activeLogistics = await Promise.race([
            inFlightLogisticsRef.current,
            new Promise((resolve) => setTimeout(() => resolve(null), 3000))
          ]);
          if (activeLogistics) {
            setLogisticsData(activeLogistics);
          }
        } catch {
          activeLogistics = null;
        }
      }

      const itemsSubtotal = latestCart.grandTotal;
      const logisticsCharge = activeLogistics ? activeLogistics.logisticsCharge || 0 : 0;
      const calculatedFinalTotal = Math.round((itemsSubtotal + logisticsCharge) * 100) / 100;

      const mapUrl =
        addressMode === 'gps' && gpsCoords
          ? `https://www.google.com/maps?q=${gpsCoords.lat},${gpsCoords.lng}`
          : '';

      const prefilledMessage = buildWhatsAppOrderMessage({
        customer: {
          name: customerName.trim(),
          phone: customerPhone.trim()
        },
        items: latestCart.items,
        grandTotal: calculatedFinalTotal,
        subtotal: itemsSubtotal,
        logistics: activeLogistics,
        finalTotal: calculatedFinalTotal,
        deliveryAddress: deliveryAddress.trim(),
        locationLink: mapUrl,
        deliveryNotes: orderNotes.trim()
      });

      const whatsAppUrl = createWhatsAppUrl(storeWhatsApp, prefilledMessage);
      if (!whatsAppUrl) {
        const msg =
          'Configured store WhatsApp number appears invalid. Please contact Y.N.K Pickles support.';
        setOrderError(msg);
        toastError(msg);
        return;
      }

      setGeneratedMessage(prefilledMessage);
      setGeneratedWhatsAppUrl(whatsAppUrl);

      // Open WhatsApp (supports both WhatsApp Mobile App & WhatsApp Web)
      // Cart is NOT cleared automatically until customer confirms sending the WhatsApp message
      let openedWindow = null;
      try {
        openedWindow = window.open(whatsAppUrl, '_blank');
      } catch {
        openedWindow = null;
      }

      if (openedWindow) {
        try {
          openedWindow.opener = null;
        } catch {
          // Cross-origin opener assignment may throw in some environments; safe to ignore
        }
        setWhatsAppOpenBlocked(false);
      } else {
        setWhatsAppOpenBlocked(true);
      }

      setShowCompletionModal(true);
    } catch (err) {
      const msg =
        err.message || 'Unable to verify your order right now. Please check your connection and try again.';
      setOrderError(msg);
      toastError(msg);
    } finally {
      setValidatingOrder(false);
      isSubmittingRef.current = false;
    }
  };

  if (cart.items.length === 0 && !showCompletionModal) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center">
        <div className="w-16 h-16 bg-cream-100 text-mango-600 rounded-full flex items-center justify-center mx-auto mb-4">
          <ShoppingBag className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-display font-bold text-gray-900 mb-2">
          Your cart is empty
        </h2>
        <p className="text-xs text-gray-500 mb-6">
          Your cart is empty. Add some delicious pickles to continue.
        </p>
        <Link
          to="/"
          className="inline-block px-6 py-2.5 bg-olive-800 hover:bg-olive-900 text-white rounded-xl text-sm font-semibold transition"
        >
          Continue Shopping
        </Link>
      </div>
    );
  }

  if (hasIssues && !showCompletionModal) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center">
        <div className="w-16 h-16 bg-amber-100 text-amber-600 rounded-full flex items-center justify-center mx-auto mb-4">
          <AlertCircle className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-display font-bold text-gray-900 mb-2">
          Cart Verification Required
        </h2>
        <p className="text-xs text-gray-600 mb-4">
          {issues?.[0] ||
            'One or more items in your cart are unavailable or need pack-size verification before placing an order.'}
        </p>
        <Link
          to="/cart"
          className="inline-flex items-center gap-2 px-6 py-2.5 bg-mango-600 hover:bg-mango-700 text-white rounded-xl text-sm font-semibold transition"
        >
          <ChevronLeft className="w-4 h-4" />
          <span>Return to Cart</span>
        </Link>
      </div>
    );
  }

  const finalTotal =
    Math.round((grandTotal + (logisticsData ? logisticsData.logisticsCharge || 0 : 0)) * 100) /
    100;

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8">
      {/* Back button */}
      <Link
        to="/cart"
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-500 hover:text-gray-900 mb-6 transition"
      >
        <ChevronLeft className="w-4 h-4" />
        <span>Back to Cart</span>
      </Link>

      <div className="mb-6">
        <h1 className="text-2xl sm:text-3xl font-display font-black text-gray-900">
          Checkout & Order via WhatsApp
        </h1>
        <p className="text-xs sm:text-sm text-gray-500 mt-1">
          Enter your delivery details, review your selected pack sizes, and tap Order via WhatsApp — no login needed.
        </p>
      </div>

      {/* Settings Error Banner */}
      {settingsError && (
        <div className="mb-6 bg-red-50 border border-red-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-red-700">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{settingsError}</span>
          </div>
          <button
            type="button"
            onClick={fetchWhatsAppNumber}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-red-200 text-red-700 text-xs font-bold hover:bg-red-100 transition shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        </div>
      )}

      <form onSubmit={handlePlaceOrder} noValidate className="space-y-6">
        {/* 1. Guest Customer Details Form */}
        <div className="bg-white rounded-3xl border border-cream-200 p-5 sm:p-6 shadow-sm space-y-4">
          <h2 className="text-xs font-bold uppercase tracking-wider text-olive-800">
            Your Contact & Delivery Details
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Customer Name */}
            <div>
              <label
                htmlFor="checkout-name"
                className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5"
              >
                Customer Name <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  id="checkout-name"
                  type="text"
                  value={customerName}
                  onChange={(e) => {
                    setCustomerName(e.target.value);
                    if (fieldErrors.customerName) {
                      setFieldErrors((prev) => ({ ...prev, customerName: undefined }));
                    }
                  }}
                  placeholder="e.g. Suresh Kumar"
                  required
                  className={`w-full pl-10 pr-4 py-2.5 rounded-xl bg-cream-50 border text-sm text-gray-900 focus:outline-none focus:ring-2 focus:bg-white transition ${
                    fieldErrors.customerName
                      ? 'border-red-400 focus:ring-red-400'
                      : 'border-cream-200 focus:ring-mango-500'
                  }`}
                />
              </div>
              {fieldErrors.customerName && (
                <p className="text-[11px] text-red-600 mt-1 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3 shrink-0" />
                  <span>{fieldErrors.customerName}</span>
                </p>
              )}
            </div>

            {/* Mobile Number */}
            <div>
              <label
                htmlFor="checkout-phone"
                className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5"
              >
                Mobile Number <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <Phone className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  id="checkout-phone"
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => {
                    setCustomerPhone(e.target.value);
                    if (fieldErrors.customerPhone) {
                      setFieldErrors((prev) => ({ ...prev, customerPhone: undefined }));
                    }
                  }}
                  placeholder="e.g. 9876543210"
                  required
                  className={`w-full pl-10 pr-4 py-2.5 rounded-xl bg-cream-50 border text-sm text-gray-900 focus:outline-none focus:ring-2 focus:bg-white transition ${
                    fieldErrors.customerPhone
                      ? 'border-red-400 focus:ring-red-400'
                      : 'border-cream-200 focus:ring-mango-500'
                  }`}
                />
              </div>
              {fieldErrors.customerPhone && (
                <p className="text-[11px] text-red-600 mt-1 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3 shrink-0" />
                  <span>{fieldErrors.customerPhone}</span>
                </p>
              )}
            </div>
          </div>

          {/* Delivery Address Selection (Primary: Live GPS, Secondary: Manual Entry) */}
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="block text-xs font-bold text-gray-700 uppercase tracking-wider">
                Delivery Address <span className="text-red-500">*</span>
              </span>
              {addressMode !== 'none' && (
                <span className="text-[11px] font-semibold text-olive-700">
                  {addressMode === 'gps' ? 'Live GPS Location' : 'Manual Address Entry'}
                </span>
              )}
            </div>

            {/* Initial Choice OR Locating OR GPS Error State */}
            {(addressMode === 'none' ||
              (addressMode === 'gps' && gpsStatus !== 'success')) && (
              <div className="space-y-3">
                {/* PRIMARY OPTION: Use My Live GPS Location */}
                <button
                  type="button"
                  onClick={handleDetectGps}
                  disabled={gpsStatus === 'locating'}
                  data-testid="gps-location-btn"
                  className="w-full flex flex-col items-center justify-center gap-1 px-5 py-4 rounded-2xl bg-gradient-to-r from-mango-500 via-mango-600 to-olive-800 hover:from-mango-600 hover:to-olive-900 text-white shadow-md hover:shadow-lg transition active:scale-[0.99] disabled:opacity-70"
                >
                  {gpsStatus === 'locating' ? (
                    <>
                      <span className="flex items-center gap-2 text-sm sm:text-base font-extrabold">
                        <RefreshCw className="w-5 h-5 animate-spin shrink-0" />
                        <span>Detecting Live GPS Location...</span>
                      </span>
                      <span className="text-xs font-medium text-amber-100">
                        Please allow location access in your browser
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="flex items-center gap-2 text-sm sm:text-base font-extrabold tracking-wide">
                        <MapPin className="w-5 h-5 shrink-0" />
                        <span>📍 Use My Live GPS Location</span>
                      </span>
                      <span className="text-xs font-medium text-amber-100">
                        Recommended – Detect your current location
                      </span>
                    </>
                  )}
                </button>

                {/* GPS Error Fallback Alert */}
                {gpsStatus === 'error' && gpsError && (
                  <div
                    role="alert"
                    data-testid="gps-error-alert"
                    className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-xs text-amber-900 flex items-start gap-2.5"
                  >
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-bold">Could not use Live GPS</p>
                      <p>{gpsError}</p>
                    </div>
                  </div>
                )}

                {/* OR Divider */}
                <div className="flex items-center gap-3">
                  <div className="h-px flex-1 bg-cream-200" />
                  <span className="text-[11px] font-bold uppercase tracking-widest text-gray-400">
                    OR
                  </span>
                  <div className="h-px flex-1 bg-cream-200" />
                </div>

                {/* SECONDARY OPTION: Enter Address Manually */}
                <button
                  type="button"
                  onClick={handleSelectManualMode}
                  data-testid="manual-address-btn"
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cream-50 hover:bg-cream-100 text-gray-700 border border-cream-300 text-xs sm:text-sm font-semibold transition"
                >
                  <Edit3 className="w-4 h-4 text-gray-500" />
                  <span>Enter Address Manually</span>
                </button>
              </div>
            )}

            {/* GPS DETECTED CARD & VERIFICATION */}
            {addressMode === 'gps' && gpsStatus === 'success' && gpsCoords && (
              <div
                data-testid="gps-address-card"
                className={`rounded-2xl border p-4 space-y-3 ${
                  addressConfirmed
                    ? 'bg-emerald-50/70 border-emerald-300'
                    : 'bg-cream-50 border-mango-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                        addressConfirmed
                          ? 'bg-emerald-600 text-white'
                          : 'bg-mango-500 text-white'
                      }`}
                    >
                      {addressConfirmed ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <Compass className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-gray-900">
                        {addressConfirmed
                          ? 'Confirmed GPS Delivery Location'
                          : 'Detected GPS Location'}
                      </p>
                      <p className="text-[11px] font-mono text-gray-500 truncate">
                        {gpsCoords.lat.toFixed(5)}, {gpsCoords.lng.toFixed(5)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 text-[11px]">
                    <a
                      href={`https://www.google.com/maps?q=${gpsCoords.lat},${gpsCoords.lng}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-mango-700 font-bold hover:underline"
                    >
                      <span>View Map</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <button
                      type="button"
                      onClick={handleDetectGps}
                      className="font-semibold text-olive-700 hover:underline"
                    >
                      Detect Again
                    </button>
                  </div>
                </div>

                {gpsWarning && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>{gpsWarning}</span>
                  </div>
                )}

                {gpsRefining && (
                  <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200 text-[11px] text-blue-800 flex items-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0" />
                    <span>Quick cached location shown — refining live GPS precision...</span>
                  </div>
                )}

                {resolvingAddress && !isEditingAddress && (
                  <div className="p-3 rounded-xl bg-white border border-cream-200 text-xs text-gray-600 flex items-center gap-2">
                    <RefreshCw className="w-4 h-4 animate-spin text-mango-600 shrink-0" />
                    <span>Looking up readable street address...</span>
                  </div>
                )}

                {!resolvingAddress && isEditingAddress ? (
                  <div className="space-y-2.5">
                    <label
                      htmlFor="checkout-address"
                      className="block text-[11px] font-bold text-gray-700 uppercase tracking-wider"
                    >
                      Complete / Edit Detected Address
                    </label>
                    <div className="relative">
                      <MapPin className="absolute left-3.5 top-3 w-4 h-4 text-gray-400" />
                      <textarea
                        id="checkout-address"
                        rows={3}
                        value={deliveryAddress}
                        onChange={(e) => {
                          userInteractedWithAddressRef.current = true;
                          setDeliveryAddress(e.target.value);
                          setAddressConfirmed(false);
                          if (fieldErrors.deliveryAddress) {
                            setFieldErrors((prev) => ({ ...prev, deliveryAddress: undefined }));
                          }
                        }}
                        placeholder="House/Flat No., Street, Landmark, Area, Town/City"
                        required
                        className={`w-full pl-10 pr-4 py-2.5 rounded-xl bg-white border text-sm text-gray-900 focus:outline-none focus:ring-2 transition ${
                          fieldErrors.deliveryAddress
                            ? 'border-red-400 focus:ring-red-400'
                            : 'border-cream-200 focus:ring-mango-500'
                        }`}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleConfirmAddress}
                        data-testid="confirm-address-btn"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs transition"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Confirm Location</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleSelectManualMode}
                        className="px-3 py-2 rounded-xl text-xs font-semibold text-gray-600 hover:text-gray-900 hover:bg-cream-100 transition"
                      >
                        Enter Address Manually
                      </button>
                    </div>
                  </div>
                ) : !resolvingAddress ? (
                  <div className="space-y-3">
                    <div
                      data-testid="detected-gps-address"
                      className="p-3 rounded-xl bg-white border border-cream-200 text-sm text-gray-900 leading-relaxed"
                    >
                      {deliveryAddress}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {!addressConfirmed ? (
                          <button
                            type="button"
                            onClick={handleConfirmAddress}
                            data-testid="confirm-address-btn"
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs transition"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            <span>Confirm Location</span>
                          </button>
                        ) : (
                          <span
                            data-testid="address-confirmed-badge"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-extrabold"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Location Confirmed</span>
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            userInteractedWithAddressRef.current = true;
                            setIsEditingAddress(true);
                            setAddressConfirmed(false);
                          }}
                          data-testid="edit-address-btn"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-cream-100 border border-cream-300 text-gray-700 text-xs font-bold transition"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit Address</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={handleSelectManualMode}
                        className="text-xs font-semibold text-gray-500 hover:text-gray-900 underline"
                      >
                        Enter Address Manually
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )}

            {/* MANUAL ADDRESS FORM (SECONDARY OPTION) */}
            {addressMode === 'manual' && (
              <div
                data-testid="manual-address-section"
                className={`rounded-2xl border p-4 space-y-3 ${
                  addressConfirmed
                    ? 'bg-emerald-50/70 border-emerald-300'
                    : 'bg-cream-50 border-cream-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-gray-800">
                    {addressConfirmed ? 'Confirmed Manual Delivery Address' : 'Enter Address Manually'}
                  </span>
                  <button
                    type="button"
                    onClick={handleDetectGps}
                    className="inline-flex items-center gap-1 text-xs font-bold text-mango-700 hover:text-mango-800 hover:underline"
                  >
                    <Compass className="w-3.5 h-3.5" />
                    <span>Use Live GPS Location Instead</span>
                  </button>
                </div>

                {addressConfirmed ? (
                  <div className="space-y-3">
                    <div
                      data-testid="confirmed-manual-address"
                      className="p-3 rounded-xl bg-white border border-cream-200 text-sm text-gray-900 leading-relaxed"
                    >
                      {deliveryAddress}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        data-testid="address-confirmed-badge"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-extrabold"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Address Confirmed</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setAddressConfirmed(false);
                          setIsEditingAddress(true);
                        }}
                        data-testid="edit-address-btn"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-cream-100 border border-cream-300 text-gray-700 text-xs font-bold transition"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit Address</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <label htmlFor="checkout-address" className="sr-only">
                      Delivery Address
                    </label>
                    <div className="relative">
                      <MapPin className="absolute left-3.5 top-3 w-4 h-4 text-gray-400" />
                      <textarea
                        id="checkout-address"
                        rows={3}
                        value={deliveryAddress}
                        onChange={(e) => {
                          setDeliveryAddress(e.target.value);
                          setAddressConfirmed(false);
                          if (fieldErrors.deliveryAddress) {
                            setFieldErrors((prev) => ({ ...prev, deliveryAddress: undefined }));
                          }
                        }}
                        placeholder="House/Flat No., Street, Landmark, Area, Town/City, Pincode"
                        required
                        className={`w-full pl-10 pr-4 py-2.5 rounded-xl bg-white border text-sm text-gray-900 focus:outline-none focus:ring-2 transition ${
                          fieldErrors.deliveryAddress
                            ? 'border-red-400 focus:ring-red-400'
                            : 'border-cream-200 focus:ring-mango-500'
                        }`}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleConfirmAddress}
                      data-testid="confirm-address-btn"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-olive-800 hover:bg-olive-900 text-white text-xs font-extrabold shadow-xs transition"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Confirm Address</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {fieldErrors.deliveryAddress && (
              <p
                role="alert"
                data-testid="address-validation-error"
                className="text-[11px] text-red-600 mt-1 flex items-center gap-1 font-medium"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{fieldErrors.deliveryAddress}</span>
              </p>
            )}
          </div>

          {/* Optional Order Notes */}
          <div>
            <label
              htmlFor="checkout-notes"
              className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5"
            >
              Order Notes <span className="text-gray-400 font-normal normal-case">(Optional)</span>
            </label>
            <input
              id="checkout-notes"
              type="text"
              value={orderNotes}
              onChange={(e) => setOrderNotes(e.target.value)}
              placeholder="e.g. Less spicy, pack separately, call before arriving..."
              className="w-full px-4 py-2.5 rounded-xl bg-cream-50 border border-cream-200 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-mango-500 focus:bg-white transition"
            />
          </div>
        </div>

        {/* 2. Complete Order Summary */}
        <div className="bg-white rounded-3xl border border-cream-200 p-5 sm:p-6 shadow-sm">
          <h2 className="text-xs font-bold uppercase tracking-wider text-olive-800 mb-3">
            Order Summary ({itemCount} {itemCount === 1 ? 'pack' : 'packs'})
          </h2>
          <div className="divide-y divide-cream-100">
            {cart.items.map((item, idx) => {
              const itemName = item.productName || item.product?.name || 'Pickle Product';
              const packSize = item.packSize || item.packLabel || '';
              const numberOfPacks = item.numberOfPacks ?? item.packs ?? 1;
              const pricePerPack = item.pricePerPack ?? item.packPrice ?? 0;
              return (
                <div
                  key={item.cartItemKey}
                  className="py-3 flex items-center justify-between gap-3 text-sm"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xs font-bold text-gray-400 w-5 shrink-0">{idx + 1}.</span>
                    <div className="min-w-0">
                      <p className="font-bold text-gray-900 truncate">{itemName}</p>
                      <p className="text-xs text-gray-500">
                        Pack Size: <strong className="text-gray-700">{packSize}</strong> •
                        Packs: <strong className="text-gray-700">{numberOfPacks}</strong> • Price:{' '}
                        {formatCurrency(pricePerPack)} / pack
                      </p>
                    </div>
                  </div>
                  <div className="font-black text-gray-900 text-right shrink-0">
                    {formatCurrency(item.subtotal)}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Pricing Breakdown */}
          <div className="mt-5 pt-4 border-t border-cream-200 space-y-2.5 text-sm">
            <div className="flex items-center justify-between text-gray-600">
              <span>Items Subtotal:</span>
              <span className="font-bold text-gray-900">{formatCurrency(grandTotal)}</span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Truck className="w-4 h-4 text-mango-600 shrink-0" />
                <span className="font-medium text-gray-700">Delivery & Logistics:</span>
                {logisticsData?.isInside && (
                  <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full uppercase tracking-wider">
                    Tanuku Circle
                  </span>
                )}
              </div>

              <div className="text-right">
                {loadingLogistics ? (
                  <span className="inline-flex items-center gap-1 text-xs text-mango-700 font-semibold">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Calculating...</span>
                  </span>
                ) : logisticsData ? (
                  logisticsData.isInside ? (
                    <div>
                      <span className="text-sm font-black text-emerald-700">FREE DELIVERY</span>
                      <p className="text-[10px] text-gray-400">Inside Tanuku Circle (₹0)</p>
                    </div>
                  ) : (
                    <div>
                      <span className="text-sm font-black text-gray-900">
                        {formatCurrency(logisticsData.logisticsCharge)}
                      </span>
                      <p className="text-[10px] text-gray-500 font-mono">
                        {logisticsData.distanceKm} km @ ₹{logisticsData.ratePerKm}/km
                      </p>
                    </div>
                  )
                ) : (
                  <span className="text-xs text-gray-500">Confirmed on WhatsApp</span>
                )}
              </div>
            </div>

            {/* Grand Total */}
            <div className="pt-3 border-t border-cream-200 flex items-center justify-between">
              <div>
                <span className="font-display font-bold text-gray-900 text-base">Grand Total:</span>
                <p className="text-[11px] text-gray-500">
                  {logisticsData?.isInside
                    ? 'Includes free delivery inside Tanuku Circle'
                    : logisticsData
                    ? `Includes ₹${logisticsData.logisticsCharge} delivery logistics`
                    : 'Free inside Tanuku Circle; outside charges confirmed on WhatsApp'}
                </p>
              </div>
              <span className="text-2xl font-black text-emerald-700">
                {formatCurrency(finalTotal)}
              </span>
            </div>
          </div>
        </div>

        {/* 3. Destination Store WhatsApp Info */}
        {destinationNumber && (
          <div className="bg-white rounded-3xl border border-cream-200 p-5 sm:p-6 shadow-sm">
            <div className="flex items-center justify-between text-xs">
              <span className="text-gray-600 font-medium">Official Y.N.K Pickles WhatsApp:</span>
              <span className="font-mono font-bold text-gray-900 text-sm">
                +{destinationNumber}
              </span>
            </div>
          </div>
        )}

        {/* 4. Highlighted Place Order with WhatsApp CTA */}
        <div className="bg-gradient-to-br from-olive-800 to-olive-950 text-white rounded-3xl p-6 sm:p-8 shadow-xl space-y-4">
          {orderError && (
            <div
              role="alert"
              data-testid="order-submit-error"
              className="p-3.5 rounded-2xl bg-red-950/60 border border-red-400/50 text-xs text-red-100 flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
              <span>{orderError}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <p className="text-xs text-olive-300 font-semibold uppercase tracking-wider">
                Direct WhatsApp Ordering
              </p>
              <h3 className="text-xl font-display font-black text-white mt-0.5">
                Grand Total: {formatCurrency(finalTotal)}
              </h3>
              <p className="text-xs text-olive-200 mt-1 max-w-md">
                Clicking opens WhatsApp with your pack sizes, prices, and delivery address pre-filled. Tap Send inside WhatsApp to complete your order.
              </p>
            </div>

            <button
              type="submit"
              disabled={validatingOrder}
              data-testid="place-order-whatsapp-btn"
              className="w-full sm:w-auto flex items-center justify-center gap-2.5 bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white font-extrabold px-7 py-4 rounded-2xl shadow-lg hover:shadow-emerald-500/25 transition active:scale-[0.98] text-sm shrink-0"
            >
              {validatingOrder ? (
                <>
                  <RefreshCw className="w-5 h-5 animate-spin" />
                  <span>Preparing Order...</span>
                </>
              ) : (
                <>
                  <MessageCircle className="w-5 h-5 fill-white" />
                  <span>Place Order with WhatsApp</span>
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {/* WhatsApp Submission Confirmation Modal */}
      {showCompletionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="bg-white rounded-3xl p-6 sm:p-8 max-w-md w-full text-center shadow-2xl border border-cream-200">
            <div
              className={`w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-4 ${
                whatsAppOpenBlocked
                  ? 'bg-amber-100 text-amber-600'
                  : 'bg-emerald-100 text-emerald-600'
              }`}
            >
              <MessageCircle className="w-8 h-8" />
            </div>

            <h3 className="text-xl font-display font-bold text-gray-900 mb-2">
              {whatsAppOpenBlocked
                ? 'Open WhatsApp to Send Your Order'
                : 'WhatsApp Opened — Send to Complete'}
            </h3>

            {whatsAppOpenBlocked ? (
              <p className="text-xs text-gray-600 mb-5 leading-relaxed">
                WhatsApp could not be opened automatically (a popup blocker may be active). Use the button below to open WhatsApp directly, or copy your order message and send it to{' '}
                <strong className="font-mono text-gray-900">+{destinationNumber}</strong>.
              </p>
            ) : (
              <p className="text-xs text-gray-600 mb-5 leading-relaxed">
                Your order details have been pre-filled in WhatsApp.
                <strong className="text-gray-900 font-bold block mt-2">
                  Important: Your order is NOT submitted yet — please tap "Send" inside WhatsApp to deliver your order to Y.N.K Pickles.
                </strong>
              </p>
            )}

            <div className="space-y-2.5">
              {generatedWhatsAppUrl && (
                <a
                  href={generatedWhatsAppUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full flex items-center justify-center gap-2 py-3 px-4 bg-emerald-500 hover:bg-emerald-600 text-white font-bold rounded-2xl text-xs shadow transition"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>{whatsAppOpenBlocked ? 'Open WhatsApp Now' : 'Open WhatsApp Again'}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}

              <button
                type="button"
                onClick={handleCopyMessage}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-cream-100 hover:bg-cream-200 text-gray-800 font-bold rounded-2xl text-xs transition"
              >
                {copiedMessage ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>{copiedMessage ? 'Order Message Copied!' : 'Copy Order Message'}</span>
              </button>

              <div className="pt-2 border-t border-cream-200 space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    clearCart();
                    setShowCompletionModal(false);
                    toastSuccess('Cart cleared! Thank you for ordering with Y.N.K Pickles.');
                    navigate('/');
                  }}
                  className="w-full py-3 bg-olive-800 hover:bg-olive-900 text-white font-bold rounded-2xl text-xs transition"
                >
                  I Sent the Message on WhatsApp (Clear Cart)
                </button>

                <button
                  type="button"
                  onClick={() => setShowCompletionModal(false)}
                  className="w-full py-2 text-gray-500 hover:text-gray-700 font-semibold text-xs"
                >
                  Keep Cart & Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
