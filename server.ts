import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  EndSensitivity,
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  StartSensitivity,
} from '@google/genai';
import {
  buildGlobalTranslationInstruction,
  isValidLanguageCode,
  pickFallbackTargetLanguage,
  type LanguageCode,
  type VoiceMode,
} from './src/lib/translationConfig.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

// Dedicated module-scope Live API client using v1beta as required by BidiGenerateContent
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

interface ClientConfigMessage {
  type: 'config';
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  voiceMode: VoiceMode;
  voiceName?: string;
}

interface ClientAudioMessage {
  type: 'audio';
  data: string;
}

interface ClientPingMessage {
  type: 'ping';
  ts: number;
}

type ClientMessage = ClientConfigMessage | ClientAudioMessage | ClientPingMessage;

async function startServer() {
  const app = express();

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  const server = http.createServer(app);
  server.on('connection', (socket) => {
    socket.setNoDelay(true);
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws/live',
    perMessageDeflate: false,
  });

  wss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosing = false;
    let isConnecting = false;
    let activeSessionSeq = 0;

    const sendToClient = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const closeGeminiSession = () => {
      activeSessionSeq++;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close errors during teardown
        }
        liveSession = null;
      }
    };

    clientWs.on('message', async (raw, isBinary) => {
      if (isBinary) {
        if (!liveSession) return;
        try {
          const buf = Buffer.isBuffer(raw)
            ? raw
            : Buffer.from(raw as ArrayBuffer);
          liveSession.sendRealtimeInput({
            audio: {
              data: buf.toString('base64'),
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch (err: unknown) {
          const message =
            err instanceof Error ? err.message : 'Error enviando audio al stream.';
          sendToClient({ type: 'error', message });
        }
        return;
      }

      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        sendToClient({ type: 'pong', ts: msg.ts, serverTs: Date.now() });
        return;
      }

      if (msg.type === 'config') {
        if (isConnecting || isClosing) return;

        if (!process.env.GEMINI_API_KEY) {
          sendToClient({
            type: 'error',
            message:
              'GEMINI_API_KEY no está configurada en el servidor. Configúrala en Settings > Secrets.',
          });
          return;
        }

        isConnecting = true;
        closeGeminiSession();
        const mySeq = activeSessionSeq;

        const sourceLanguage: LanguageCode = isValidLanguageCode(msg.sourceLanguage)
          ? msg.sourceLanguage
          : 'en';
        let targetLanguage: LanguageCode = isValidLanguageCode(msg.targetLanguage)
          ? msg.targetLanguage
          : pickFallbackTargetLanguage(sourceLanguage);

        if (targetLanguage === sourceLanguage) {
          targetLanguage = pickFallbackTargetLanguage(sourceLanguage);
        }

        const voiceMode: VoiceMode = msg.voiceMode === 'announcer' ? 'announcer' : 'replica';
        const voiceName = msg.voiceName || 'Charon';

        const systemInstruction = buildGlobalTranslationInstruction(
          sourceLanguage,
          targetLanguage
        );

        try {
          const config: Parameters<typeof liveAi.live.connect>[0]['config'] = {
            responseModalities: [Modality.AUDIO],
            translationConfig: {
              targetLanguageCode: targetLanguage,
              echoTargetLanguage: false,
            },
            realtimeInputConfig: {
              automaticActivityDetection: {
                startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
                endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
                prefixPaddingMs: 60,
                silenceDurationMs: 180,
              },
            },
            systemInstruction,
          };

          if (voiceMode === 'announcer') {
            config.speechConfig = {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName,
                },
              },
            };
          }

          const session = await liveAi.live.connect({
            model: 'gemini-4-live-translate',
            config,
            callbacks: {
              onopen: () => {
                if (mySeq !== activeSessionSeq) return;
                sendToClient({ type: 'session_open' });
              },
              onmessage: (message: LiveServerMessage) => {
                if (mySeq !== activeSessionSeq) return;
                const content = message.serverContent;
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendToClient({
                      type: 'audio',
                      data: part.inlineData.data,
                    });
                  }
                }
                if (content?.interrupted) {
                  sendToClient({ type: 'interrupted' });
                }
                if (content?.turnComplete) {
                  sendToClient({ type: 'turn_complete' });
                }
              },
              onerror: (err: unknown) => {
                if (mySeq !== activeSessionSeq) return;
                const errMsg =
                  err instanceof Error ? err.message : 'Error en la sesión de Gemini Live API';
                sendToClient({ type: 'error', message: errMsg });
              },
              onclose: (ev: { code?: number; reason?: string }) => {
                if (mySeq !== activeSessionSeq) return;
                if (!isClosing) {
                  sendToClient({
                    type: 'closed',
                    code: ev?.code ?? 1000,
                    reason: ev?.reason ?? '',
                  });
                }
              },
            },
          });

          if (isClosing || mySeq !== activeSessionSeq) {
            session.close();
            return;
          }

          liveSession = session;
          sendToClient({
            type: 'ready',
            sourceLanguage,
            targetLanguage,
            voiceMode,
            voiceName: voiceMode === 'announcer' ? voiceName : 'replica',
          });
        } catch (err: unknown) {
          if (mySeq !== activeSessionSeq) return;
          const message =
            err instanceof Error
              ? err.message
              : 'No se pudo iniciar la sesión con Gemini Live Translate.';
          sendToClient({ type: 'error', message });
        } finally {
          isConnecting = false;
        }
        return;
      }

      if (msg.type === 'audio' && liveSession && typeof msg.data === 'string') {
        try {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Error enviando audio al stream.';
          sendToClient({ type: 'error', message });
        }
      }
    });

    clientWs.on('close', () => {
      isClosing = true;
      closeGeminiSession();
    });

    clientWs.on('error', () => {
      isClosing = true;
      closeGeminiSession();
    });
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`MarketDub Live server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start MarketDub Live server:', err);
  process.exit(1);
});
