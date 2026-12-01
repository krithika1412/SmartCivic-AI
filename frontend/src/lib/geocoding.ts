export interface ReverseGeocodeResult {
  address: string | null;
  city: string | null;
}

export interface LocationSearchResult {
  displayName: string;
  latitude: number;
  longitude: number;
  city: string | null;
}

/**
 * Forward geocode a place name, street, or landmark using OpenStreetMap Nominatim.
 */
export async function searchLocations(query: string): Promise<LocationSearchResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < 3) return [];

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);

  try {
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('q', trimmed);
    url.searchParams.set('addressdetails', '1');
    url.searchParams.set('limit', '5');

    const res = await fetch(url.toString(), {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });

    if (!res.ok) return [];

    const rows = (await res.json()) as Array<{
      display_name: string;
      lat: string;
      lon: string;
      address?: {
        city?: string;
        town?: string;
        village?: string;
        municipality?: string;
        county?: string;
      };
    }>;

    return rows
      .map((item) => {
        const lat = Number(item.lat);
        const lon = Number(item.lon);
        if (Number.isNaN(lat) || Number.isNaN(lon)) return null;
        const city =
          item.address?.city ||
          item.address?.town ||
          item.address?.village ||
          item.address?.municipality ||
          item.address?.county ||
          null;
        return {
          displayName: item.display_name,
          latitude: Number(lat.toFixed(6)),
          longitude: Number(lon.toFixed(6)),
          city,
        };
      })
      .filter((x): x is LocationSearchResult => x !== null);
  } catch {
    return [];
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Reverse geocode coordinates into a readable address using OpenStreetMap Nominatim.
 * Fails gracefully if offline or rate-limited.
 */
export async function reverseGeocode(
  latitude: number,
  longitude: number,
): Promise<ReverseGeocodeResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);

  try {
    const url = new URL('https://nominatim.openstreetmap.org/reverse');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('lat', latitude.toFixed(6));
    url.searchParams.set('lon', longitude.toFixed(6));

    const res = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      return { address: null, city: null };
    }

    const data = (await res.json()) as {
      display_name?: string;
      address?: {
        city?: string;
        town?: string;
        village?: string;
        municipality?: string;
        county?: string;
      };
    };

    const city =
      data.address?.city ||
      data.address?.town ||
      data.address?.village ||
      data.address?.municipality ||
      data.address?.county ||
      null;

    return {
      address: data.display_name ?? null,
      city,
    };
  } catch {
    return { address: null, city: null };
  } finally {
    window.clearTimeout(timer);
  }
}
