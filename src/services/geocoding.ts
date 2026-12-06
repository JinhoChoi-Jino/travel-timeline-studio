const geocodeCache = new Map<string, string>();
const inFlightRequests = new Map<string, Promise<string>>();

/** ~220m bucket so multiple photos at the same travel spot share 1 single network request */
function cacheKey(lat: number, lng: number): string {
  const bLat = (Math.round(lat * 500) / 500).toFixed(3);
  const bLng = (Math.round(lng * 500) / 500).toFixed(3);
  return `${bLat},${bLng}`;
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 7000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface BigDataCloudResponse {
  city?: string;
  locality?: string;
  principalSubdivision?: string;
  countryName?: string;
  localityInfo?: {
    administrative?: Array<{ name?: string; adminLevel?: number }>;
  };
}

interface NominatimResponse {
  address?: {
    city?: string;
    town?: string;
    village?: string;
    borough?: string;
    suburb?: string;
    quarter?: string;
    county?: string;
    state?: string;
    country?: string;
  };
}

function formatLocationParts(parts: Array<string | undefined>): string {
  const unique: string[] = [];
  for (const raw of parts) {
    const clean = raw?.trim();
    if (!clean) continue;
    if (!unique.some((existing) => existing === clean || existing.includes(clean) || clean.includes(existing))) {
      unique.push(clean);
    }
    if (unique.length >= 2) break;
  }
  return unique.join(' ');
}

async function fetchReverseGeocode(latitude: number, longitude: number): Promise<string> {
  // 1. BigDataCloud Client Reverse Geocode API (fast, CORS-friendly, no API key)
  try {
    const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(
      latitude
    )}&longitude=${encodeURIComponent(longitude)}&localityLanguage=ko`;
    const res = await fetchWithTimeout(bdcUrl, {}, 7000);
    if (res.ok) {
      const data: BigDataCloudResponse = await res.json();
      const label = formatLocationParts([
        data.city || data.principalSubdivision,
        data.locality,
        data.countryName,
      ]);
      if (label) {
        return label;
      }
    }
  } catch {
    // Fall through to Nominatim
  }

  // 2. OpenStreetMap Nominatim Fallback
  try {
    const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${encodeURIComponent(
      latitude
    )}&lon=${encodeURIComponent(longitude)}&accept-language=ko&zoom=14`;
    const res = await fetchWithTimeout(
      nomUrl,
      { headers: { Accept: 'application/json' } },
      7000
    );
    if (res.ok) {
      const data: NominatimResponse = await res.json();
      const addr = data.address;
      if (addr) {
        const label = formatLocationParts([
          addr.city || addr.town || addr.county || addr.state,
          addr.borough || addr.suburb || addr.quarter || addr.village,
          addr.country,
        ]);
        if (label) {
          return label;
        }
      }
    }
  } catch {
    // Graceful fallback when offline
  }

  return '';
}

/**
 * Free client-side reverse geocoding with in-flight deduplication and 220m bucket caching:
 * 15 photos taken at the same tourist spot make ONLY 1 network request instead of 15.
 */
export async function reverseGeocode(latitude: number, longitude: number): Promise<string> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';

  const key = cacheKey(latitude, longitude);
  if (geocodeCache.has(key)) {
    return geocodeCache.get(key) ?? '';
  }

  const existing = inFlightRequests.get(key);
  if (existing) {
    return existing;
  }

  const pending = fetchReverseGeocode(latitude, longitude)
    .then((label) => {
      if (label) {
        geocodeCache.set(key, label);
      }
      return label;
    })
    .finally(() => {
      inFlightRequests.delete(key);
    });

  inFlightRequests.set(key, pending);
  return pending;
}
