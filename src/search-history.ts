import type { Place } from './place-search';

const storageKey = 'roadfolio:recent-searches';
const historyLimit = 5;

function isCoordinatePair(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
    && Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
}

function isStoredPlace(value: unknown): value is Place {
  if (!value || typeof value !== 'object') return false;
  const { name, detail, category, center, zoom, bounds, road, kilometres } = value as Partial<Place>;
  if (typeof name !== 'string' || !name || typeof detail !== 'string') return false;
  if (category !== undefined && typeof category !== 'string') return false;
  if (!isCoordinatePair(center) || !Number.isFinite(zoom)) return false;
  if (bounds !== undefined && !(Array.isArray(bounds) && bounds.length === 2 && bounds.every(isCoordinatePair))) {
    return false;
  }
  if (kilometres !== undefined && (!road || !kilometres || !Number.isFinite(kilometres.start) || kilometres.start < 0
    || (kilometres.end !== undefined && (!Number.isFinite(kilometres.end) || kilometres.end < 0)))) {
    return false;
  }
  if (road === undefined) return true;
  if (!road || !Array.isArray(road.wayIds) || !road.wayIds.length) return false;
  return road.wayIds.every(id => Number.isSafeInteger(id) && id > 0)
    && (road.countryCode === undefined || typeof road.countryCode === 'string');
}

export function createSearchHistory() {
  let recent: Place[] = [];
  let canWrite = true;

  function list(): Place[] {
    if (canWrite) {
      try {
        const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
        recent = Array.isArray(saved) ? saved.filter(isStoredPlace).slice(0, historyLimit) : [];
      } catch {
        // Keep the in-memory list if browser storage is unavailable or unreadable.
      }
    }
    return recent;
  }

  function remember(place: Place): void {
    const others = list().filter(previous => previous.name !== place.name || previous.detail !== place.detail
      || previous.center[0] !== place.center[0] || previous.center[1] !== place.center[1]
      || previous.kilometres?.start !== place.kilometres?.start || previous.kilometres?.end !== place.kilometres?.end);
    recent = [place, ...others].slice(0, historyLimit);
    if (canWrite) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(recent));
      } catch {
        canWrite = false;
      }
    }
  }

  return { list, remember };
}
