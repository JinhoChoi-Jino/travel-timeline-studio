import type { MediaClip } from '../types/timeline';
import { loadImageElement } from './mediaProcessor';

interface DemoSeed {
  id: string;
  url: string;
  filename: string;
  capturedAt: string; // ISO local-like
  latitude: number;
  longitude: number;
  location: string;
}

const BASE = import.meta.env.BASE_URL;

const DEMO_SEEDS: DemoSeed[] = [
  {
    id: 'demo_01',
    url: `${BASE}demo/01_flight.jpg`,
    filename: 'IMG_4012_Flight.jpg',
    capturedAt: '2026-11-21T08:15:00',
    latitude: 35.5494,
    longitude: 139.7798,
    location: '도쿄 상공',
  },
  {
    id: 'demo_02',
    url: `${BASE}demo/02_daikanyama.jpg`,
    filename: 'IMG_4089_Daikanyama.jpg',
    capturedAt: '2026-11-21T14:40:00',
    latitude: 35.6481,
    longitude: 139.7031,
    location: '도쿄 다이칸야마',
  },
  {
    id: 'demo_03',
    url: `${BASE}demo/03_higashiyama.jpg`,
    filename: 'IMG_4174_Higashiyama.jpg',
    capturedAt: '2026-11-21T18:25:00',
    latitude: 34.9977,
    longitude: 135.7805,
    location: '교토 히가시야마',
  },
  {
    id: 'demo_04',
    url: `${BASE}demo/04_kyoto_garden.jpg`,
    filename: 'IMG_4210_Nanzenji.jpg',
    capturedAt: '2026-11-22T09:10:00',
    latitude: 35.0112,
    longitude: 135.7937,
    location: '교토 난젠지',
  },
  {
    id: 'demo_05',
    url: `${BASE}demo/05_tokyo_tower.jpg`,
    filename: 'IMG_4308_Minato.jpg',
    capturedAt: '2026-11-22T21:45:00',
    latitude: 35.6586,
    longitude: 139.7454,
    location: '도쿄 미나토구',
  },
];

export async function loadDemoTravelClips(): Promise<MediaClip[]> {
  const clips: MediaClip[] = [];

  for (const seed of DEMO_SEEDS) {
    let resolvedUrl = seed.url;
    try {
      const res = await fetch(seed.url);
      if (res.ok) {
        const blob = await res.blob();
        resolvedUrl = URL.createObjectURL(blob);
      }
    } catch {
      // Fallback to direct URL
    }

    const img = await loadImageElement(resolvedUrl);
    clips.push({
      id: `${seed.id}_${Date.now()}`,
      kind: 'photo',
      source: 'demo',
      filename: seed.filename,
      objectUrl: resolvedUrl,
      thumbnailUrl: resolvedUrl,
      mimeType: 'image/jpeg',
      width: img.naturalWidth || 1080,
      height: img.naturalHeight || 1920,
      capturedAt: new Date(seed.capturedAt).getTime(),
      isTimeUnknown: false,
      latitude: seed.latitude,
      longitude: seed.longitude,
      location: seed.location,
      element: img,
    });
  }

  return clips;
}
