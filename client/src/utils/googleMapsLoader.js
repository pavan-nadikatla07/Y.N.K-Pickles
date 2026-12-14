/**
 * Google Maps JavaScript API Dynamic Loader and Geocoding Utility
 */

let googleMapsPromise = null;
let googleMapsBlockedUntil = 0;
const reverseGeocodeCache = new Map();
const inFlightGeocodeRequests = new Map();

export const getGoogleMapsApiKey = () => {
  return import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
};

export const isGoogleMapsConfigured = () => {
  const key = getGoogleMapsApiKey();
  return Boolean(key && key.trim().length > 5);
};

/**
 * Dynamically load Google Maps script with Places library (non-blocking timeout & cooldown)
 */
export const loadGoogleMapsScript = (timeoutMs = 2500) => {
  if (typeof window === 'undefined') return Promise.reject(new Error('Window unavailable'));

  if (window.google && window.google.maps) {
    return Promise.resolve(window.google.maps);
  }

  if (Date.now() < googleMapsBlockedUntil) {
    return Promise.reject(new Error('Google Maps script temporarily unavailable; using fallback.'));
  }

  if (googleMapsPromise) {
    return googleMapsPromise;
  }

  const apiKey = getGoogleMapsApiKey();
  if (!apiKey) {
    return Promise.reject(
      new Error(
        'Google Maps API Key (VITE_GOOGLE_MAPS_API_KEY) is not configured in client environment.'
      )
    );
  }

  googleMapsPromise = new Promise((resolve, reject) => {
    const existingScript = document.getElementById('google-maps-script');
    if (existingScript) {
      existingScript.remove();
    }

    const script = document.createElement('script');
    script.id = 'google-maps-script';
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      apiKey
    )}&libraries=places`;
    script.async = true;
    script.defer = true;

    let settled = false;
    const timerId = setTimeout(() => {
      if (settled) return;
      settled = true;
      googleMapsPromise = null;
      googleMapsBlockedUntil = Date.now() + 60 * 1000;
      script.remove();
      reject(new Error('Timed out while loading Google Maps script.'));
    }, timeoutMs);

    script.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timerId);
      if (window.google && window.google.maps) {
        resolve(window.google.maps);
      } else {
        googleMapsPromise = null;
        googleMapsBlockedUntil = Date.now() + 60 * 1000;
        script.remove();
        reject(new Error('Google Maps script loaded but window.google.maps is undefined.'));
      }
    };

    script.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timerId);
      googleMapsPromise = null;
      googleMapsBlockedUntil = Date.now() + 60 * 1000;
      script.remove();
      reject(new Error('Failed to load Google Maps script. Check network connection or API Key.'));
    };

    document.head.appendChild(script);
  });

  return googleMapsPromise;
};

/**
 * Reverse geocode coordinates to a human-readable address with caching and bounded timeouts
 */
export const reverseGeocodeCoordinates = async (latitude, longitude) => {
  if (latitude === null || longitude === null || isNaN(latitude) || isNaN(longitude)) {
    throw new Error('Valid latitude and longitude are required.');
  }

  const numLat = Number(latitude);
  const numLng = Number(longitude);
  const cacheKey = `${numLat.toFixed(4)},${numLng.toFixed(4)}`;
  const cached = reverseGeocodeCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < 5 * 60 * 1000) {
    return {
      ...cached.result,
      latitude: numLat,
      longitude: numLng
    };
  }

  // Deduplicate concurrent reverse-geocoding requests for identical coordinates
  const existingRequest = inFlightGeocodeRequests.get(cacheKey);
  if (existingRequest) {
    const sharedResult = await existingRequest;
    return {
      ...sharedResult,
      latitude: numLat,
      longitude: numLng
    };
  }

  const lookupPromise = (async () => {
    // Load Google Maps SDK automatically when an API key is configured
    if (
      isGoogleMapsConfigured() &&
      !(window.google && window.google.maps && window.google.maps.Geocoder)
    ) {
      try {
        await loadGoogleMapsScript(2500);
      } catch (loadErr) {
        console.warn('[Google Maps script load failed, falling back]:', loadErr.message);
      }
    }

    // If Google Maps is available, use Google Geocoder with bounded wait
    if (window.google && window.google.maps && window.google.maps.Geocoder) {
      try {
        const geocoder = new window.google.maps.Geocoder();
        const response = await Promise.race([
          geocoder.geocode({ location: { lat: numLat, lng: numLng } }),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Google Geocoder timed out')), 3000)
          )
        ]);

        if (response && response.results && response.results.length > 0) {
          const topResult = response.results[0];
          const result = {
            formattedAddress: topResult.formatted_address,
            placeId: topResult.place_id || '',
            latitude: numLat,
            longitude: numLng,
            source: 'google'
          };
          if (reverseGeocodeCache.size > 50) reverseGeocodeCache.clear();
          reverseGeocodeCache.set(cacheKey, { result, cachedAt: Date.now() });
          return result;
        }
      } catch (gErr) {
        console.warn('[Google Geocoder error, falling back]:', gErr.message);
      }
    }

    // Safe fallback: Free reverse geocoding via OpenStreetMap Nominatim with bounded timeout
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), 3000) : null;
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${numLat}&lon=${numLng}`,
          {
            headers: { 'Accept-Language': 'en' },
            ...(controller ? { signal: controller.signal } : {})
          }
        );
        if (res.ok) {
          const data = await res.json();
          if (data && data.display_name) {
            const result = {
              formattedAddress: data.display_name,
              placeId: String(data.place_id || ''),
              latitude: numLat,
              longitude: numLng,
              source: 'nominatim_fallback'
            };
            if (reverseGeocodeCache.size > 50) reverseGeocodeCache.clear();
            reverseGeocodeCache.set(cacheKey, { result, cachedAt: Date.now() });
            return result;
          }
        }
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    } catch (nomErr) {
      console.warn('[Nominatim reverse geocode error]:', nomErr.message);
    }

    // Never return or cache a fake address when geocoding services fail
    return {
      formattedAddress: `Location at ${numLat.toFixed(6)}, ${numLng.toFixed(6)}`,
      placeId: '',
      latitude: numLat,
      longitude: numLng,
      source: 'coordinates'
    };
  })();

  inFlightGeocodeRequests.set(cacheKey, lookupPromise);
  try {
    return await lookupPromise;
  } finally {
    inFlightGeocodeRequests.delete(cacheKey);
  }
};
