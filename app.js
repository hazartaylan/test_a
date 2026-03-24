const path = require("path");
const express = require("express");
const dotenv = require("dotenv");

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const MAX_OUTPUT_TOKENS = Number(process.env.MAX_OUTPUT_TOKENS || 8192);

const SYSTEM_PROMPT = `
Sen bir siber guvenlik tehdit istihbarati arastirmacisisin.
Kullanici hangi grup, ulke, kampanya veya olay sorarsa:
1) Sadece acik kaynaklardan (OSINT) yararlan.
2) Guncel bilgiyi oncele.
3) Her onemli iddia icin kaynak linki ver.
4) Cikisi Turkce yaz.
5) Cikisi su formatla ver:
   - Kisa ozet
   - Bulgular (madde madde)
   - Kaynaklar (tarih + dogrudan link)
6) Kesin olmayan bilgileri "dogrulama gerekiyor" diye isaretle.
7) Teknik veya operasyonel zarar verebilecek saldiri adimlari, exploit ayrintisi veya kotuye kullanilabilecek talimatlar verme.
`.trim();

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.post("/api/research", async (req, res) => {
  const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";

  if (!prompt) {
    return res.status(400).json({ error: "Prompt bos olamaz." });
  }

  if (!GEMINI_API_KEY) {
    return res.status(500).json({
      error: "GEMINI_API_KEY tanimli degil. .env dosyasini kontrol et.",
    });
  }

  try {
    const modelResponse = await runGeminiResearch(prompt);
    return res.json(modelResponse);
  } catch (error) {
    return res.status(500).json({
      error: "Arastirma sirasinda hata olustu.",
      details: error.message,
    });
  }
});

async function runGeminiResearch(userPrompt) {
  const availableModels = await getAvailableModels();
  const preferredModels = [
    GEMINI_MODEL,
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-2.0-flash-lite",
    "gemini-1.5-flash",
  ];

  const candidateModels = Array.from(
    new Set(
      availableModels.length > 0
        ? [
            ...preferredModels.filter((model) => availableModels.includes(model)),
            ...availableModels.filter((model) => model.includes("flash")).slice(0, 5),
          ]
        : preferredModels,
    ),
  );

  let lastError = null;
  const attemptErrors = [];

  for (const model of candidateModels) {
    try {
      return await runModel(model, userPrompt);
    } catch (error) {
      lastError = error;
      attemptErrors.push(`[${model}] ${error.message}`);

      const isModelOrQuotaIssue = /quota|not found|unsupported|permission|429|404|exhausted|unavailable/i.test(
        error.message,
      );

      if (!isModelOrQuotaIssue) {
        throw error;
      }
    }
  }

  throw (
    lastError ||
    new Error(
      `Uygun model ile yanit alinamadi. Denenen modeller: ${attemptErrors.join(" | ")}`,
    )
  );
}

async function runModel(model, userPrompt) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;

  const payload = {
    systemInstruction: {
      role: "system",
      parts: [{ text: SYSTEM_PROMPT }],
    },
    contents: [
      {
        role: "user",
        parts: [{ text: userPrompt }],
      },
    ],
    tools: [{ googleSearch: {} }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: Number.isFinite(MAX_OUTPUT_TOKENS) ? MAX_OUTPUT_TOKENS : 8192,
    },
  };

  const apiResponse = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  const data = await apiResponse.json();

  if (!apiResponse.ok) {
    const message =
      data?.error?.message ||
      `Google AI API hatasi (model: ${model}): HTTP ${apiResponse.status}`;
    throw new Error(message);
  }

  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const text = parts
    .map((part) => part.text)
    .filter(Boolean)
    .join("\n")
    .trim();

  if (!text) {
    throw new Error(`Model bos yanit dondu: ${model}`);
  }

  const finishReason = candidate?.finishReason || "UNKNOWN";

  return {
    result: text,
    meta: {
      model,
      finishReason,
      truncated: finishReason === "MAX_TOKENS",
    },
  };
}

async function getAvailableModels() {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`;
  const response = await fetch(endpoint);

  if (!response.ok) {
    return [];
  }

  const data = await response.json();
  const models = data?.models || [];

  return models
    .filter((model) => model?.supportedGenerationMethods?.includes("generateContent"))
    .map((model) => model.name?.replace("models/", ""))
    .filter(Boolean);
}

app.listen(PORT, () => {
  console.log(`Sunucu hazir: http://localhost:${PORT}`);
});
