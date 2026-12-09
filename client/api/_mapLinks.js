// Ссылка «найти на карте» в Яндекс.Картах по координатам или адресу/ориентиру в Ташкенте.
export function mapSearchUrl(query, coords = null) {
  const lat = Number(coords?.lat);
  const lng = Number(coords?.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    return `https://yandex.uz/maps/?pt=${lng},${lat}&z=15&l=map`;
  }
  const q = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (q.length < 3) return null;
  const full = /ташкент|toshkent/i.test(q) ? q : `Ташкент, ${q}`;
  return `https://yandex.uz/maps/?text=${encodeURIComponent(full)}`;
}
