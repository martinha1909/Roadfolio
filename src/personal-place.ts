import { isCoordinates, type Coordinates } from './geography.ts';

export const placeCategories = {
  solitude: {
    label: 'Solitude spot', color: '#30614d',
    icon: 'M12 3 7 10h3l-5 6h14l-5-6h3L12 3Zm0 13v5',
  },
  viewpoint: {
    label: 'Scenic viewpoint', color: '#495b87',
    icon: 'M4 7h4l2-3h4l2 3h4v12H4z M15.5 13a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0Z',
  },
  trailhead: {
    label: 'Trailhead', color: '#805739',
    icon: 'M15.5 5a1.5 1.5 0 1 0-3 0 1.5 1.5 0 1 0 3 0ZM14 8l2 4h3m-5-4-3 6 3 2v5m-3-7-2 4-3 3m7-12-4 1-2 3m12-1v9',
  },
} as const;

export type PlaceCategory = keyof typeof placeCategories;
export const placeCategoryIds = Object.keys(placeCategories) as PlaceCategory[];
export const placeNameLimit = 120;
export const placeNotesLimit = 2000;

// Categories are ordered with the primary first.
export type PlaceDetails = {
  point: Coordinates;
  name: string;
  categories: PlaceCategory[];
  notes: string;
};

export type PersonalPlace = PlaceDetails & { id: string; version: number };

export function isPlaceDetails(value: unknown): value is PlaceDetails {
  if (!value || typeof value !== 'object') return false;
  const { point, name, categories, notes } = value as Partial<PlaceDetails>;
  return isCoordinates(point) && typeof name === 'string' && name.trim().length > 0
    && name.length <= placeNameLimit && typeof notes === 'string' && notes.length <= placeNotesLimit
    && Array.isArray(categories) && categories.length > 0 && categories.length <= placeCategoryIds.length
    && new Set(categories).size === categories.length
    && categories.every(category => typeof category === 'string' && Object.hasOwn(placeCategories, category));
}
