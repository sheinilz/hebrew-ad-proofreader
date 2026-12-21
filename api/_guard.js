// Simple in-memory guard for a public site: per-IP hourly limit + payload cap.
// Note: serverless instances don't share memory, so this is a soft limit,
// not a hard quota. Set a spending cap in Google AI Studio as the real guard.
const hits = new Map();
const LIMIT_PER_HOUR = 20;
const MAX_BASE64_CHARS = 11_000_000; // ~8MB image

export function guard(req, res, imageBase64) {
  if (typeof imageBase64 === 'string' && imageBase64.length > MAX_BASE64_CHARS) {
    res.status(413).json({ error: 'התמונה גדולה מדי. נסי תמונה עד 8MB.' });
    return false;
  }
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 3_600_000);
  if (recent.length >= LIMIT_PER_HOUR) {
    res.status(429).json({ error: 'הגעת למגבלת השימוש לשעה זו. נסי שוב מאוחר יותר.' });
    return false;
  }
  recent.push(now);
  hits.set(ip, recent);
  return true;
}
