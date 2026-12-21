import { GoogleGenAI } from '@google/genai';

export interface GeminiFinding {
  severity: 'info' | 'alerta' | 'crítico';
  title: string;
  explanation: string;
  branchName: string;
  date: string;
}

export interface GeminiAnalysisResponse {
  available: boolean;
  model: string;
  findings: GeminiFinding[];
  errorMessage?: string;
}

const DEFAULT_MODEL = 'gemini-helium';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const FINDINGS_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      description: 'Lista breve de hallazgos operativos y contables en español de Colombia.',
      items: {
        type: 'object',
        properties: {
          severity: {
            type: 'string',
            enum: ['info', 'alerta', 'crítico'],
            description: 'Severidad del hallazgo: info, alerta o crítico.',
          },
          title: {
            type: 'string',
            description: 'Título corto y claro del hallazgo (máximo 10 palabras).',
          },
          explanation: {
            type: 'string',
            description: 'Explicación breve en español basada únicamente en las cifras ya calculadas.',
          },
          branchName: {
            type: 'string',
            description: 'Nombre de la sede involucrada o "Consolidado" si aplica a varias sedes.',
          },
          date: {
            type: 'string',
            description: 'Fecha en formato YYYY-MM-DD relacionada con el hallazgo.',
          },
        },
        required: ['severity', 'title', 'explanation', 'branchName', 'date'],
      },
    },
  },
  required: ['findings'],
};

/**
 * Generates operational findings using @google/genai Interactions API on ALREADY-CALCULATED metrics.
 * Never calculates or classifies money. If Gemini is unavailable or errors out, returns graceful fallback.
 */
export async function analyzeClosuresWithGemini(params: {
  scope: 'branch' | 'consolidated';
  referenceDate: string;
  dataPayload: unknown;
}): Promise<GeminiAnalysisResponse> {
  const model = process.env['GEMINI_MODEL']?.trim() || DEFAULT_MODEL;
  const ai = getGeminiClient();

  if (!ai) {
    return {
      available: false,
      model,
      findings: [],
      errorMessage:
        'Análisis con IA no disponible: configura la variable GEMINI_API_KEY en el servidor.',
    };
  }

  const systemInstruction =
    'Eres un auditor operativo contable de Copaques (Colombia). ' +
    'Recibirás exclusivamente cifras YA CALCULADAS de cuadres diarios de caja (en pesos colombianos enteros). ' +
    'NUNCA recalcules ni inventes cifras; limita tu análisis a detectar patrones reales en los datos suministrados: ' +
    'diferencias recurrentes, pendientes que se acumulan varios días, sobrantes, notas crédito inusuales, ' +
    'proporción efectivo/tarjeta atípica y días sin cerrar o devueltos. ' +
    'Devuelve entre 1 y 5 hallazgos concretos, redactados en español de Colombia, sin tecnicismos innecesarios.';

  const userPrompt =
    params.scope === 'consolidated'
      ? `Analiza el consolidado multisede de Copaques para la fecha ${params.referenceDate} y su contexto reciente:\n${JSON.stringify(params.dataPayload)}`
      : `Analiza el historial reciente de la sede hasta la fecha ${params.referenceDate}:\n${JSON.stringify(params.dataPayload)}`;

  const callOnce = async () =>
    ai.interactions.create({
      model,
      system_instruction: systemInstruction,
      input: userPrompt,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: FINDINGS_SCHEMA,
      },
    });

  try {
    let interaction;
    try {
      interaction = await callOnce();
    } catch (firstErr) {
      const status = (firstErr as { status?: number })?.status;
      // Retry once on transient network or 5xx errors
      if (!status || status >= 500 || status === 429) {
        await new Promise((r) => setTimeout(r, 800));
        interaction = await callOnce();
      } else {
        throw firstErr;
      }
    }

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      return {
        available: true,
        model,
        findings: [],
      };
    }

    const parsed = JSON.parse(rawText) as { findings?: GeminiFinding[] };
    const findings: GeminiFinding[] = Array.isArray(parsed.findings)
      ? parsed.findings.slice(0, 6).map((f): GeminiFinding => {
          const severity: GeminiFinding['severity'] =
            f.severity === 'crítico'
              ? 'crítico'
              : f.severity === 'alerta'
                ? 'alerta'
                : 'info';
          return {
            severity,
            title: String(f.title ?? 'Hallazgo operativo'),
            explanation: String(f.explanation ?? ''),
            branchName: String(f.branchName ?? 'Consolidado'),
            date: String(f.date ?? params.referenceDate),
          };
        })
      : [];

    return {
      available: true,
      model,
      findings,
    };
  } catch (error) {
    console.error('Error al consultar Gemini:', error);
    const status = (error as { status?: number })?.status;
    let errorMessage =
      'No fue posible obtener el análisis de IA en este momento. El cuadre de caja continúa operando con normalidad.';
    if (status === 400 || status === 401 || status === 403) {
      errorMessage =
        'La clave GEMINI_API_KEY configurada no es válida o no tiene permisos para este modelo. El cuadre sigue operando normalmente.';
    } else if (status === 429) {
      errorMessage =
        'Se alcanzó temporalmente el límite de consultas de IA. Intenta de nuevo en unos minutos.';
    }
    return {
      available: false,
      model,
      findings: [],
      errorMessage,
    };
  }
}
