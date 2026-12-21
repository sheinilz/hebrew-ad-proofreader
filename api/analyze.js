import { GoogleGenAI, Type } from '@google/genai';
import { guard } from './_guard.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Gemini grounding often uses a 0-1000 scale even when asked for percents.
// Normalize defensively so a box never gets clamped into a corner.
function pct(value, fallback) {
  let v = Number(value);
  if (!Number.isFinite(v)) return fallback;
  while (v > 100) v /= 10;
  return Math.min(100, Math.max(0, v));
}
function normalizeBox(box, fallback = { x: 10, y: 10, width: 30, height: 6 }) {
  if (!box || typeof box !== 'object') return { ...fallback };
  // If ANY coordinate exceeds 100 the whole box is on a 0-1000 scale:
  // divide every value, including small ones like height=60 (-> 6%).
  const raw = [box.x, box.y, box.width, box.height].map(Number);
  if (raw.some((v) => Number.isFinite(v) && v > 100)) {
    box = { x: raw[0] / 10, y: raw[1] / 10, width: raw[2] / 10, height: raw[3] / 10 };
  }
  const x = Math.min(98, pct(box.x, fallback.x));
  const y = Math.min(98, pct(box.y, fallback.y));
  const width = Math.min(100 - x, Math.max(2, pct(box.width, fallback.width)));
  const height = Math.min(100 - y, Math.max(1, pct(box.height, fallback.height)));
  return { x, y, width, height };
}
function normalizeAudit(audit) {
  if (!audit || !Array.isArray(audit.fixes)) return audit;
  audit.fixes = audit.fixes.map((fix) => {
    let fontSizePercent = Number(fix.fontSizePercent);
    if (!Number.isFinite(fontSizePercent) || fontSizePercent <= 0) fontSizePercent = 4;
    while (fontSizePercent > 25) fontSizePercent /= 10;
    return {
      ...fix,
      box: normalizeBox(fix.box),
      lineBox: fix.lineBox ? normalizeBox(fix.lineBox) : null,
      fontSizePercent: Math.min(25, Math.max(1, fontSizePercent)),
    };
  });
  return audit;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { imageBase64, mimeType, brandDictionary = [] } = req.body || {};

    if (!imageBase64) {
      return res.status(400).json({ error: 'לא התקבלה תמונה. נסי להעלות שוב.' });
    }
    if (!guard(req, res, imageBase64)) return;

    const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const ignoredTerms = brandDictionary.length
      ? `Do NOT flag or modify these brand/protected terms: ${brandDictionary.join(', ')}.`
      : '';

    const prompt = `
Analyze all Hebrew text visible in this promotional image.
Identify:
1. Spelling mistakes (שגיאות כתיב).
2. Duplicate consecutive letters or duplicated words caused by AI image generators (e.g., "מבצצעים", "הנחהה", "חינם חינם").
3. Non-standard Hebrew phrasing, missing/wrong gender agreement, or broken punctuation.
${ignoredTerms}

For every fix, also report WHERE the erroneous text is in the image, as precisely as you can.
CRITICAL coordinate rules:
- All coordinates are PERCENT of the image size, from 0 to 100. NEVER use a 0-1000 scale.
  Example: text starting one quarter from the left and halfway down has x=25, y=50 (not 250, 500).
- box: {x, y, width, height}. x,y is the TOP-LEFT corner; width/height are the box size, all in percent.
- box must enclose the ENTIRE erroneous word or phrase, including every letter, with a small margin.
  Do not return a tiny box around one letter, and do not return only a point.
- lineText: the complete visible line of text containing the error, exactly as written.
- correctedLine: that same complete line after correction, with all other words unchanged.
- lineBox: {x, y, width, height} in percent (0-100), tightly enclosing that complete line.
- textColor: estimated hex color of the letters, e.g. "#1a1a1a".
- bgColor: estimated hex color of the background directly behind the letters, e.g. "#ffffff".
- fontSizePercent: estimated font size as percent of the image HEIGHT (e.g. a headline might be 6, small print 2). Never above 25.
- bold: true if the text looks bold/heavy.
Look carefully at the image layout before answering; accurate coordinates matter more than anything else.

Return a structured JSON audit. If no errors exist, return an empty fixes array.
    `.trim();

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: [
        {
          inlineData: {
            data: cleanBase64,
            mimeType: mimeType || 'image/png',
          },
        },
        prompt,
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            hasErrors: { type: Type.BOOLEAN },
            extractedFullText: { type: Type.STRING },
            fixes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  original: { type: Type.STRING },
                  corrected: { type: Type.STRING },
                  reason: { type: Type.STRING },
                  locationHint: { type: Type.STRING },
                  lineText: { type: Type.STRING },
                  correctedLine: { type: Type.STRING },
                  lineBox: {
                    type: Type.OBJECT,
                    properties: {
                      x: { type: Type.NUMBER },
                      y: { type: Type.NUMBER },
                      width: { type: Type.NUMBER },
                      height: { type: Type.NUMBER },
                    },
                    required: ['x', 'y', 'width', 'height'],
                  },
                  box: {
                    type: Type.OBJECT,
                    properties: {
                      x: { type: Type.NUMBER },
                      y: { type: Type.NUMBER },
                      width: { type: Type.NUMBER },
                      height: { type: Type.NUMBER },
                    },
                    required: ['x', 'y', 'width', 'height'],
                  },
                  textColor: { type: Type.STRING },
                  bgColor: { type: Type.STRING },
                  fontSizePercent: { type: Type.NUMBER },
                  bold: { type: Type.BOOLEAN },
                },
                required: ['original', 'corrected', 'reason', 'locationHint', 'lineText', 'correctedLine', 'box', 'lineBox', 'textColor', 'bgColor', 'fontSizePercent', 'bold'],
              },
            },
          },
          required: ['hasErrors', 'extractedFullText', 'fixes'],
        },
      },
    });

    const audit = normalizeAudit(JSON.parse(response.text));
    return res.status(200).json(audit);
  } catch (error) {
    console.error('Analyze API error:', error);
    const msg = String(error?.message || '');
    let friendly = 'הסריקה נכשלה. נסי שוב בעוד רגע.';
    if (/429|quota|RESOURCE_EXHAUSTED/i.test(msg)) {
      friendly = 'הגענו למגבלת השימוש החינמית כרגע. נסי שוב מאוחר יותר.';
    } else if (/api key|API_KEY|401|403/i.test(msg)) {
      friendly = 'יש בעיה במפתח ה־Gemini של האתר. כדאי לבדוק אותו בהגדרות.';
    }
    return res.status(500).json({ error: friendly });
  }
}
