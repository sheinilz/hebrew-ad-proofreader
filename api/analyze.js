import { GoogleGenAI, Type } from '@google/genai';
import { guard } from './_guard.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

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

For every fix, also report WHERE the erroneous word or short phrase is in the image, as precisely as you can:
- box: {x, y, width, height} in PERCENT of the image dimensions (0-100).
  x,y = top-left corner of the erroneous text; width/height = its size.
  The box must tightly surround ONLY the erroneous word/phrase (not the whole line unless the whole line is wrong).
  Look carefully at the image layout before answering; accurate coordinates matter more than anything else.
- textColor: estimated hex color of the letters, e.g. "#1a1a1a".
- bgColor: estimated hex color of the background directly behind the letters, e.g. "#ffffff".
- fontSizePercent: estimated font size as percent of the image HEIGHT (e.g. a headline might be 6, small print 2).
- bold: true if the text looks bold/heavy.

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
                required: ['original', 'corrected', 'reason', 'locationHint', 'box', 'textColor', 'bgColor', 'fontSizePercent', 'bold'],
              },
            },
          },
          required: ['hasErrors', 'extractedFullText', 'fixes'],
        },
      },
    });

    const audit = JSON.parse(response.text);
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
