const geocodeCache = new Map<string, string>();

function cacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(3)},${lng.toFixed(3)}`;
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

/**
 * Free client-side reverse geocoding:
 * 1) BigDataCloud client API (no key, generous client-side CORS support)
 * 2) Fallback: OpenStreetMap Nominatim
 */
export async function reverseGeocode(latitude: number, longitude: number): Promise<string> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';

  const key = cacheKey(latitude, longitude);
  if (geocodeCache.has(key)) {
    return geocodeCache.get(key) ?? '';
  }

  // 1. BigDataCloud Client Reverse Geocode API
  try {
    const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(
      latitude
    )}&longitude=${encodeURIComponent(longitude)}&localityLanguage=ko`;
    const res = await fetch(bdcUrl, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const data: BigDataCloudResponse = await res.json();
      const label = formatLocationParts([
        data.city || data.principalSubdivision,
        data.locality,
        data.countryName,
      ]);
      if (label) {
        geocodeCache.set(key, label);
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
    const res = await fetch(nomUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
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
          geocodeCache.set(key, label);
          return label;
        }
      }
    }
  } catch {
    // Graceful fallback when offline
  }

  return '';
}
