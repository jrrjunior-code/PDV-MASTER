import { GoogleGenAI, Type } from "@google/genai";

// Relatório item 17: a chave é lida do build do Vite (import.meta.env).
// O acesso anterior via variável global de Node quebrava o bundle: esse
// objeto não existe no navegador, e qualquer import deste serviço
// explodia o app.
export const getGeminiApiKey = (): string | undefined => {
  const apiKey = import.meta.env.VITE_GEMINI_API_KEY;

  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    return undefined;
  }

  return apiKey.trim();
};

// Safety check for API Key
const getClient = () => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    console.warn("VITE_GEMINI_API_KEY not found in env");
    return null;
  }
  return new GoogleGenAI({ apiKey });
};

export const GeminiService = {
  /**
   * Helps identify NCM/Fiscal classification anomalies
   */
  auditProduct: async (productName: string, currentNcm: string) => {
    const ai = getClient();
    if (!ai) return null;

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `Para o produto de varejo brasileiro "${productName}", o NCM "${currentNcm}" parece correto? 
        Se não, sugira o código NCM mais provável. 
        Responda apenas JSON no formato: {"valid": boolean, "suggestion": string, "reason": string}`,
        config: {
            responseMimeType: "application/json",
            responseSchema: {
                type: Type.OBJECT,
                properties: {
                    valid: { type: Type.BOOLEAN },
                    suggestion: { type: Type.STRING },
                    reason: { type: Type.STRING }
                }
            }
        }
      });
      return JSON.parse(response.text);
    } catch (e) {
      return null;
    }
  }
};