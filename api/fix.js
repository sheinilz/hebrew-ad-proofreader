import { GoogleGenAI, Type } from '@google/genai';
import { guard } from './_guard.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

function buildStrictRtlPrompt(fixes) {
  const instructions = fixes
    .map((f, idx) => {
      const charOrder = f.corrected.split('').join(' -> ');
      return `${idx + 1}. Replace "${f.original}" with exact Hebrew string "${f.corrected}" (Location: ${f.locationHint}). Strict right-to-left character sequence: [${charOrder}].`;
    })
    .join('\n');

  return `
Edit this promotional image to fix ONLY the specified Hebrew text errors.
STRICT VISUAL & TYPOGRAPHIC CONSTRAINTS:
- Keep the exact background, lighting, colors, graphics, logos, layout, and font styling unchanged.
- Do NOT mirror, flip, or reverse any Hebrew glyphs. Every Hebrew letter must face the correct standard orientation.
- Maintain strict right-to-left (RTL) reading order.
- Do NOT duplicate letters or add extra decorative elements.

Required text replacements:
${instructions}
  `.trim();
}

async function verifyHebrewRendering(imageBase64, expectedFixes) {
  const expectedStrings = expectedFixes.map((f) => f.corrected).join(' | ');
  const prompt = `
Inspect the Hebrew typography in this edited image.
Verify that these exact words appear cleanly without mirrored/flipped letters, backwards RTL-to-LTR ordering, or duplicate letters:
Expected Hebrew phrases: ${expectedStrings}
Return JSON indicating whether the rendering passed typographic verification.
  `.trim();

  const res = await ai.models.generateContent({
    model: 'gemini-3.5-flash-lite',
    contents: [
      { inlineData: { data: imageBase64, mimeType: 'image/png' } },
      prompt,
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          passed: { type: Type.BOOLEAN },
          issueDescription: { type: Type.STRING },
        },
        required: ['passed', 'issueDescription'],
      },
    },
  });

  return JSON.parse(res.text);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { imageBase64, mimeType, fixes } = req.body;

    if (!imageBase64 || !Array.isArray(fixes) || fixes.length === 0) {
      return res.status(400).json({ error: 'Missing image or fixes list' });
    }
    if (!guard(req, res, imageBase64)) return;

    let currentBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    let currentMime = mimeType || 'image/png';
    const logs = [];
    let finalImageBase64 = null;

    // Max 2 passes (initial render + 1 self-correction pass if RTL glyph issue detected)
    for (let attempt = 1; attempt <= 2; attempt++) {
      const editPrompt = buildStrictRtlPrompt(fixes);

      const editResponse = await ai.models.generateContent({
        model: 'gemini-nano-banana-2.1',
        contents: [
          { inlineData: { data: currentBase64, mimeType: currentMime } },
          editPrompt,
        ],
      });

      let renderedBase64 = null;
      for (const candidate of editResponse.candidates || []) {
        for (const part of candidate.content?.parts || []) {
          if (part.inlineData?.data) {
            renderedBase64 = part.inlineData.data;
            break;
          }
        }
        if (renderedBase64) break;
      }

      if (!renderedBase64) {
        throw new Error('Image model did not return an image output');
      }

      finalImageBase64 = renderedBase64;
      const check = await verifyHebrewRendering(renderedBase64, fixes);

      logs.push({
        attempt,
        passed: check.passed,
        note: check.issueDescription,
      });

      if (check.passed) {
        break;
      }

      currentBase64 = renderedBase64;
      currentMime = 'image/png';
    }

    return res.status(200).json({
      imageBase64: `data:image/png;base64,${finalImageBase64}`,
      verificationLogs: logs,
    });
  } catch (error) {
    console.error('Fix API error:', error);
    return res.status(500).json({ error: error.message || 'Image rendering failed' });
  }
}
