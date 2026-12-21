import { GoogleGenAI, Type } from '@google/genai';
import { guard } from './_guard.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { imageBase64, mimeType, brandDictionary = [] } = req.body;

    if (!imageBase64) {
      return res.status(400).json({ error: 'Missing image payload' });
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
                },
                required: ['original', 'corrected', 'reason', 'locationHint'],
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
    return res.status(500).json({ error: error.message || 'Analysis failed' });
  }
}
