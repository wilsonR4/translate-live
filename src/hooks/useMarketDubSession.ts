import { useCallback, useEffect, useRef, useState } from 'react';
import { PCM_CAPTURE_WORKLET_CODE } from '../lib/audioWorkletCode';
import type { LanguageCode, VoiceMode } from '../lib/translationConfig';

export type AudioSourceType = 'tab' | 'mic';

export type SessionStatus =
  | 'idle'
  | 'capturing'
  | 'connecting'
  | 'live'
  | 'error';

export interface SessionConfig {
  sourceType: AudioSourceType;
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  voiceMode: VoiceMode;
  voiceName: string;
}

const JITTER_BUFFER_TARGET_SEC = 0.11; // ~110 ms target cushion for dub playback
const MAX_BUFFER_LAG_SEC = 0.5; // Auto-flush playback queue once accumulated lag > 500 ms

function base64ToFloat32Pcm24k(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

function formatCaptureError(
  err: unknown,
  sourceType: AudioSourceType
): {
  message: string;
  isDisplayPolicyBlocked: boolean;
} {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const name = err instanceof DOMException ? err.name : '';

  if (sourceType === 'tab') {
    if (
      raw.toLowerCase().includes('permissions policy') ||
      raw.toLowerCase().includes('display-capture')
    ) {
      return {
        isDisplayPolicyBlocked: true,
        message:
          'El navegador bloqueó la captura de pestaña dentro de este iframe por política de permisos (display-capture). Ábrelo en una pestaña independiente o usa Micrófono.',
      };
    }
    if (
      name === 'NotAllowedError' ||
      raw.toLowerCase().includes('permission denied')
    ) {
      return {
        isDisplayPolicyBlocked: false,
        message:
          'Se canceló o denegó el permiso para compartir la pestaña. Selecciona la pestaña y marca "Compartir audio de la pestaña".',
      };
    }
    if (
      name === 'NotSupportedError' ||
      !navigator.mediaDevices?.getDisplayMedia
    ) {
      return {
        isDisplayPolicyBlocked: true,
        message:
          'Tu navegador o vista actual no soporta captura de audio de pestaña (getDisplayMedia). Abre la app en una pestaña independiente o usa Micrófono.',
      };
    }
  } else {
    if (
      name === 'NotAllowedError' ||
      raw.toLowerCase().includes('permission denied')
    ) {
      return {
        isDisplayPolicyBlocked: false,
        message:
          'Permiso de micrófono denegado. Habilita el acceso al micrófono en tu navegador e inténtalo de nuevo.',
      };
    }
    if (name === 'NotFoundError') {
      return {
        isDisplayPolicyBlocked: false,
        message:
          'No se encontró ningún micrófono conectado en este dispositivo.',
      };
    }
  }

  return {
    isDisplayPolicyBlocked: false,
    message: raw || 'Permiso de captura de audio cancelado o no disponible.',
  };
}

export function useMarketDubSession() {
  const [status, setStatus] = useState<SessionStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDisplayPolicyBlocked, setIsDisplayPolicyBlocked] =
    useState<boolean>(false);
  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [inputLevel, setInputLevel] = useState<number>(0);
  const [outputLevel, setOutputLevel] = useState<number>(0);
  const [isDucking, setIsDucking] = useState<boolean>(false);
  const [balance, setBalance] = useState<number>(90); // 90 = 20% Original / 100% Doblaje
  const [monitorMicAudio, setMonitorMicAudio] = useState<boolean>(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [bufferDepthMs, setBufferDepthMs] = useState<number>(0);
  const [activeSourceType, setActiveSourceType] =
    useState<AudioSourceType>('tab');

  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const origGainRef = useRef<GainNode | null>(null);
  const dubGainRef = useRef<GainNode | null>(null);
  const dubAnalyserRef = useRef<AnalyserNode | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef<number>(0);
  const workletUrlRef = useRef<string | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const sessionAttemptIdRef = useRef<number>(0);
  const isSessionReadyRef = useRef<boolean>(false);
  const intentionalCloseRef = useRef<boolean>(false);

  // Auto-reconnect state (exponential backoff) for unexpected WS closures
  const configRef = useRef<SessionConfig | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  const reconnectScheduledRef = useRef<boolean>(false);

  const balanceRef = useRef<number>(balance);
  const monitorMicRef = useRef<boolean>(monitorMicAudio);
  const sourceTypeRef = useRef<AudioSourceType>('tab');
  const isDuckingRef = useRef<boolean>(false);
  const lastDubEndRef = useRef<number>(0);
  const speechSentAtRef = useRef<number | null>(null);
  const statusRef = useRef<SessionStatus>('idle');

  const lastMeterUiAtRef = useRef<number>(0);
  const lastOutMeterUiAtRef = useRef<number>(0);

  useEffect(() => {
    balanceRef.current = balance;
  }, [balance]);

  useEffect(() => {
    monitorMicRef.current = monitorMicAudio;
  }, [monitorMicAudio]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const computeGains = useCallback((bal: number) => {
    const dubGain = Math.min(1, bal / 50);
    const origBaseGain = Math.min(1, (100 - bal) / 50);
    return { dubGain, origBaseGain };
  }, []);

  const isOriginalAudible = useCallback(() => {
    const { origBaseGain } = computeGains(balanceRef.current);
    if (origBaseGain <= 0) return false;
    if (sourceTypeRef.current === 'mic' && !monitorMicRef.current) return false;
    return true;
  }, [computeGains]);

  const applyMixerGains = useCallback(
    (duckingActive: boolean) => {
      const { dubGain, origBaseGain } = computeGains(balanceRef.current);
      const shouldMuteOriginal =
        origBaseGain <= 0 ||
        (sourceTypeRef.current === 'mic' && !monitorMicRef.current);

      const effectiveOrig = shouldMuteOriginal
        ? 0
        : duckingActive
        ? origBaseGain * 0.15
        : origBaseGain;

      if (dubGainRef.current && outputCtxRef.current) {
        dubGainRef.current.gain.setTargetAtTime(
          dubGain,
          outputCtxRef.current.currentTime,
          0.025
        );
      }
      if (origGainRef.current && inputCtxRef.current) {
        origGainRef.current.gain.setTargetAtTime(
          effectiveOrig,
          inputCtxRef.current.currentTime,
          duckingActive ? 0.03 : 0.14
        );
      }
    },
    [computeGains]
  );

  useEffect(() => {
    if (!isOriginalAudible() && isDuckingRef.current) {
      isDuckingRef.current = false;
      setIsDucking(false);
    }
    applyMixerGains(isDuckingRef.current);
  }, [balance, monitorMicAudio, applyMixerGains, isOriginalAudible]);

  const flushQueuedSources = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Already ended
      }
    }
    activeSourcesRef.current.clear();

    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
  }, []);

  const clearAudioBuffer = useCallback(() => {
    flushQueuedSources();
    isDuckingRef.current = false;
    setIsDucking(false);
    setBufferDepthMs(0);
    applyMixerGains(false);
  }, [applyMixerGains, flushQueuedSources]);

  const cleanupResources = useCallback(
    (nextStatus: SessionStatus = 'idle') => {
      sessionAttemptIdRef.current++;
      isSessionReadyRef.current = false;

      const willReconnect =
        reconnectScheduledRef.current && configRef.current !== null;
      intentionalCloseRef.current = !willReconnect;

      if (reconnectTimerRef.current !== null) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (!willReconnect) {
        reconnectAttemptRef.current = 0;
      }
      reconnectScheduledRef.current = false;

      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }

      clearAudioBuffer();

      // Keep the media stream alive while an auto-reconnect is pending so the
      // user doesn't have to re-grant capture permissions.
      if (!willReconnect && mediaStreamRef.current) {
        for (const track of mediaStreamRef.current.getTracks()) {
          track.onended = null;
          track.stop();
        }
        mediaStreamRef.current = null;
      }

      if (wsRef.current) {
        const ws = wsRef.current;
        wsRef.current = null;
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          if (
            ws.readyState === WebSocket.OPEN ||
            ws.readyState === WebSocket.CONNECTING
          ) {
            ws.close(1000, 'Client stopped');
          }
        } catch {
          // Ignore
        }
      }

      if (workletNodeRef.current) {
        try {
          workletNodeRef.current.port.onmessage = null;
          workletNodeRef.current.disconnect();
        } catch {
          // Ignore
        }
        workletNodeRef.current = null;
      }

      if (inputCtxRef.current) {
        inputCtxRef.current.close().catch(() => {});
        inputCtxRef.current = null;
      }

      if (outputCtxRef.current) {
        outputCtxRef.current.close().catch(() => {});
        outputCtxRef.current = null;
      }

      if (workletUrlRef.current) {
        URL.revokeObjectURL(workletUrlRef.current);
        workletUrlRef.current = null;
      }

      origGainRef.current = null;
      dubGainRef.current = null;
      dubAnalyserRef.current = null;
      speechSentAtRef.current = null;
      setInputLevel(0);
      setOutputLevel(0);
      setBufferDepthMs(0);
      setIsDucking(false);
      setSourceLabel('');
      setStatus(nextStatus);
    },
    [clearAudioBuffer]
  );

  const stopSession = useCallback(() => {
    cleanupResources('idle');
  }, [cleanupResources]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
    setIsDisplayPolicyBlocked(false);
    if (statusRef.current === 'error') {
      setStatus('idle');
    }
  }, []);

  const scheduleDubAudioChunk = useCallback(
    (base64Pcm: string) => {
      const ctx = outputCtxRef.current;
      const dubGain = dubGainRef.current;
      if (!ctx || !dubGain) return;

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const float32 = base64ToFloat32Pcm24k(base64Pcm);
      if (float32.length === 0) return;

      const now = ctx.currentTime;

      // Automatic queue drain: if accumulated playback lag exceeds 500 ms,
      // flush the backlog immediately so dubbed audio snaps back to live timing.
      if (nextStartTimeRef.current - now > MAX_BUFFER_LAG_SEC) {
        flushQueuedSources();
      }

      const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
      audioBuffer.getChannelData(0).set(float32);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(dubGain);

      const startTime = Math.max(nextStartTimeRef.current, now + 0.015);
      const queueAhead = Math.max(0, startTime - now);
      // Keep jitter buffer tight around 100ms cushion using smooth adaptive catch-up
      const rate =
        queueAhead > 0.35
          ? 1.15
          : queueAhead > JITTER_BUFFER_TARGET_SEC
          ? 1.08
          : 1.0;
      source.playbackRate.value = rate;
      nextStartTimeRef.current = startTime + audioBuffer.duration / rate;
      lastDubEndRef.current = nextStartTimeRef.current;

      activeSourcesRef.current.add(source);
      source.onended = () => {
        activeSourcesRef.current.delete(source);
        source.disconnect();
      };

      source.start(startTime);

      // Skip ducking calculation completely when Original audio is at 0% to save CPU
      if (isOriginalAudible() && !isDuckingRef.current) {
        isDuckingRef.current = true;
        setIsDucking(true);
        applyMixerGains(true);
      }
    },
    [applyMixerGains, flushQueuedSources, isOriginalAudible]
  );

  const startSessionRef = useRef<
    ((config: SessionConfig, isReconnect?: boolean) => Promise<void>) | null
  >(null);

  // Exponential-backoff parameters for auto-reconnecting the Gemini Live WS.
  const RECONNECT_BASE_DELAY_MS = 500;
  const RECONNECT_MAX_DELAY_MS = 16000;
  const RECONNECT_MAX_ATTEMPTS = 8;

  const scheduleReconnect = useCallback(() => {
    const config = configRef.current;
    if (!config || reconnectTimerRef.current !== null) return;

    const attempt = reconnectAttemptRef.current;
    if (attempt >= RECONNECT_MAX_ATTEMPTS) {
      setErrorMessage(
        'No se pudo restablecer la conexión con Gemini Live tras varios intentos. Detén la sesión y vuelve a iniciarla.'
      );
      setStatus('error');
      return;
    }

    reconnectAttemptRef.current = attempt + 1;
    const delay = Math.min(
      RECONNECT_BASE_DELAY_MS * Math.pow(2, attempt),
      RECONNECT_MAX_DELAY_MS
    );

    setErrorMessage(
      `Conexión perdida. Reconectando con Gemini Live (intento ${
        attempt + 1
      }/${RECONNECT_MAX_ATTEMPTS}) en ${(delay / 1000).toFixed(1)} s…`
    );
    setStatus('connecting');

    reconnectScheduledRef.current = true;
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      reconnectScheduledRef.current = false;
      const cfg = configRef.current;
      if (!cfg) return;
      // If the user stopped the session meanwhile, mediaStreamRef was cleared
      // and no reconnect should happen.
      if (!mediaStreamRef.current) return;
      startSessionRef.current?.(cfg, true);
    }, delay);
  }, []);

  const startSession = useCallback(
    async (config: SessionConfig, isReconnect = false) => {
      cleanupResources('capturing');
      const attemptId = sessionAttemptIdRef.current;
      intentionalCloseRef.current = false;
      configRef.current = config;

      setErrorMessage(null);
      setIsDisplayPolicyBlocked(false);
      setLatencyMs(null);
      sourceTypeRef.current = config.sourceType;
      setActiveSourceType(config.sourceType);

      // On auto-reconnect the user is still live and the media stream from the
      // previous attempt is still active: reuse it (requesting getDisplayMedia
      // / getUserMedia again would pop a new browser permission picker).
      let stream: MediaStream | null = null;
      if (isReconnect && mediaStreamRef.current) {
        const reusableTracks = mediaStreamRef.current.getAudioTracks();
        if (
          reusableTracks.length > 0 &&
          reusableTracks.every((t) => t.readyState === 'live')
        ) {
          stream = mediaStreamRef.current;
        }
      }

      if (!stream) {
        try {
          if (config.sourceType === 'tab') {
            if (!navigator.mediaDevices?.getDisplayMedia) {
              throw new Error(
                'getDisplayMedia is not supported in this browser context.'
              );
            }
            const displayStream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
              },
            });

            if (attemptId !== sessionAttemptIdRef.current) {
              for (const t of displayStream.getTracks()) t.stop();
              return;
            }

            const audioTracks = displayStream.getAudioTracks();
            if (audioTracks.length === 0) {
              for (const t of displayStream.getTracks()) t.stop();
              throw new Error(
                'No se detectó audio en la pestaña compartida. Activa la casilla "Compartir audio de la pestaña" en el selector del navegador.'
              );
            }

            for (const vt of displayStream.getVideoTracks()) {
              vt.stop();
              displayStream.removeTrack(vt);
            }
            stream = displayStream;
            setSourceLabel(
              audioTracks[0].label || 'Audio de pestaña del navegador'
            );
          } else {
            if (!navigator.mediaDevices?.getUserMedia) {
              throw new Error('getUserMedia no está disponible en este navegador.');
            }
            const micStream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            });

            if (attemptId !== sessionAttemptIdRef.current) {
              for (const t of micStream.getTracks()) t.stop();
              return;
            }

            const audioTracks = micStream.getAudioTracks();
            stream = micStream;
            setSourceLabel(audioTracks[0]?.label || 'Micrófono del sistema');
          }
        } catch (err: unknown) {
          if (attemptId !== sessionAttemptIdRef.current) return;
          const formatted = formatCaptureError(err, config.sourceType);
          setIsDisplayPolicyBlocked(formatted.isDisplayPolicyBlocked);
          setErrorMessage(formatted.message);
          setStatus('error');
          return;
        }
      }

      mediaStreamRef.current = stream;
      const primaryTrack = stream.getAudioTracks()[0];
      if (primaryTrack) {
        primaryTrack.onended = () => {
          if (attemptId === sessionAttemptIdRef.current) {
            cleanupResources('idle');
          }
        };
      }

      setStatus('connecting');

      try {
        const inputCtx = new AudioContext();
        inputCtxRef.current = inputCtx;
        if (inputCtx.state === 'suspended') {
          await inputCtx.resume();
        }

        let outputCtx: AudioContext;
        try {
          outputCtx = new AudioContext({ sampleRate: 24000 });
        } catch {
          outputCtx = new AudioContext();
        }
        outputCtxRef.current = outputCtx;
        if (outputCtx.state === 'suspended') {
          await outputCtx.resume();
        }
        nextStartTimeRef.current = outputCtx.currentTime;

        if (attemptId !== sessionAttemptIdRef.current) {
          inputCtx.close().catch(() => {});
          outputCtx.close().catch(() => {});
          return;
        }

        const { dubGain, origBaseGain } = computeGains(balanceRef.current);

        const dubGainNode = outputCtx.createGain();
        dubGainNode.gain.value = dubGain;
        const dubAnalyser = outputCtx.createAnalyser();
        dubAnalyser.fftSize = 256;
        dubGainNode.connect(dubAnalyser);
        dubAnalyser.connect(outputCtx.destination);
        dubGainRef.current = dubGainNode;
        dubAnalyserRef.current = dubAnalyser;

        const mediaSource = inputCtx.createMediaStreamSource(stream);
        const origGainNode = inputCtx.createGain();
        const shouldMuteOrig =
          config.sourceType === 'mic' && !monitorMicRef.current;
        origGainNode.gain.value = shouldMuteOrig ? 0 : origBaseGain;
        mediaSource.connect(origGainNode);
        origGainNode.connect(inputCtx.destination);
        origGainRef.current = origGainNode;

        const blob = new Blob([PCM_CAPTURE_WORKLET_CODE], {
          type: 'application/javascript',
        });
        const workletUrl = URL.createObjectURL(blob);
        workletUrlRef.current = workletUrl;
        await inputCtx.audioWorklet.addModule(workletUrl);

        // Bail out if a newer attempt (or a stop) superseded this one while the
        // worklet module was loading; also close the contexts we just created.
        if (attemptId !== sessionAttemptIdRef.current) {
          inputCtx.close().catch(() => {});
          outputCtx.close().catch(() => {});
          return;
        }

        const workletNode = new AudioWorkletNode(
          inputCtx,
          'pcm-capture-processor'
        );
        workletNodeRef.current = workletNode;

        const silentGain = inputCtx.createGain();
        silentGain.gain.value = 0;
        mediaSource.connect(workletNode);
        workletNode.connect(silentGain);
        silentGain.connect(inputCtx.destination);

        const wsProtocol =
          window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        let ws: WebSocket;
        try {
          ws = new WebSocket(`${wsProtocol}//${window.location.host}/ws/live`);
        } catch {
          // Immediate failure creating the socket: retry with backoff.
          scheduleReconnect();
          return;
        }
        wsRef.current = ws;

        ws.onopen = () => {
          if (attemptId !== sessionAttemptIdRef.current) {
            ws.close();
            return;
          }
          ws.send(
            JSON.stringify({
              type: 'config',
              sourceLanguage: config.sourceLanguage,
              targetLanguage: config.targetLanguage,
              voiceMode: config.voiceMode,
              voiceName: config.voiceName,
            })
          );
        };

        ws.onmessage = (event) => {
          if (attemptId !== sessionAttemptIdRef.current) return;
          let msg: {
            type: string;
            data?: string;
            message?: string;
            reason?: string;
            code?: number;
          };
          try {
            msg = JSON.parse(event.data as string);
          } catch {
            return;
          }

          if (msg.type === 'ready') {
            isSessionReadyRef.current = true;
            reconnectAttemptRef.current = 0;
            setErrorMessage(null);
            setStatus('live');
            return;
          }

          if (msg.type === 'audio' && msg.data) {
            if (speechSentAtRef.current !== null) {
              const elapsed = Math.round(
                performance.now() - speechSentAtRef.current
              );
              if (elapsed > 20 && elapsed < 15000) {
                setLatencyMs(elapsed);
              }
              speechSentAtRef.current = null;
            }
            scheduleDubAudioChunk(msg.data);
            return;
          }

          if (msg.type === 'interrupted') {
            clearAudioBuffer();
            return;
          }

          if (msg.type === 'error') {
            setErrorMessage(
              msg.message || 'Error en la sesión de Gemini Live API.'
            );
            // Keep the user "live": tear down transport and auto-reconnect with backoff.
            reconnectScheduledRef.current = true;
            cleanupResources('connecting');
            scheduleReconnect();
            return;
          }

          if (msg.type === 'closed') {
            const abnormal =
              (typeof msg.code === 'number' && msg.code !== 1000) ||
              statusRef.current === 'connecting';
            if (abnormal) {
              setErrorMessage(
                msg.reason ||
                  `La sesión de Gemini Live se cerró inesperadamente (código ${msg.code ?? 'desconocido'}).`
              );
              reconnectScheduledRef.current = true;
              cleanupResources('connecting');
              scheduleReconnect();
            } else {
              cleanupResources('idle');
            }
          }
        };

        ws.onerror = () => {
          if (attemptId !== sessionAttemptIdRef.current) return;
          setErrorMessage('Error de conexión WebSocket con el servidor.');
          reconnectScheduledRef.current = true;
          cleanupResources('connecting');
          scheduleReconnect();
        };

        ws.onclose = (ev) => {
          if (
            attemptId !== sessionAttemptIdRef.current ||
            intentionalCloseRef.current
          ) {
            return;
          }
          if (ev.code !== 1000 || statusRef.current === 'connecting') {
            // Unexpected close while the user is still live -> auto-reconnect
            setErrorMessage(
              ev.reason ||
                `Conexión WebSocket cerrada inesperadamente (${ev.code}).`
            );
            reconnectScheduledRef.current = true;
            cleanupResources('connecting');
            scheduleReconnect();
          } else {
            cleanupResources('idle');
          }
        };

        workletNode.port.onmessage = (e) => {
          if (attemptId !== sessionAttemptIdRef.current) return;
          const payload = e.data as {
            type: 'meter' | 'pcm';
            rms: number;
            buffer?: ArrayBuffer;
          };

          const nowMs = performance.now();
          if (nowMs - lastMeterUiAtRef.current >= 60) {
            lastMeterUiAtRef.current = nowMs;
            const normalized = Math.min(1, Math.pow(payload.rms * 3.5, 0.7));
            setInputLevel(normalized);
          }

          if (
            payload.type === 'pcm' &&
            payload.buffer &&
            isSessionReadyRef.current &&
            ws.readyState === WebSocket.OPEN
          ) {
            if (payload.rms > 0.012 && speechSentAtRef.current === null) {
              speechSentAtRef.current = nowMs;
            }
            ws.send(payload.buffer);
          }
        };

        const freqBuffer = new Uint8Array(dubAnalyser.frequencyBinCount);
        const tick = () => {
          if (attemptId !== sessionAttemptIdRef.current) return;
          if (dubAnalyserRef.current && outputCtxRef.current) {
            const nowAudio = outputCtxRef.current.currentTime;
            const nowUi = performance.now();

            if (nowUi - lastOutMeterUiAtRef.current >= 60) {
              lastOutMeterUiAtRef.current = nowUi;
              dubAnalyserRef.current.getByteTimeDomainData(freqBuffer);
              let sum = 0;
              for (let i = 0; i < freqBuffer.length; i++) {
                const v = (freqBuffer[i] - 128) / 128;
                sum += v * v;
              }
              const rmsOut = Math.sqrt(sum / freqBuffer.length);
              setOutputLevel(Math.min(1, Math.pow(rmsOut * 4.2, 0.72)));

              const remaining = Math.max(
                0,
                nextStartTimeRef.current - nowAudio
              );
              setBufferDepthMs(Math.round(remaining * 1000));
            }

            if (isDuckingRef.current) {
              const stillSpeaking =
                isOriginalAudible() && nowAudio < lastDubEndRef.current + 0.12;
              if (!stillSpeaking) {
                isDuckingRef.current = false;
                setIsDucking(false);
                applyMixerGains(false);
              }
            }
          }
          rafIdRef.current = requestAnimationFrame(tick);
        };
        rafIdRef.current = requestAnimationFrame(tick);
      } catch (err: unknown) {
        if (attemptId !== sessionAttemptIdRef.current) return;
        const msg =
          err instanceof Error
            ? err.message
            : 'No se pudo inicializar el motor de audio.';
        setErrorMessage(msg);
        if (isReconnect) {
          // Keep retrying with backoff instead of dropping to a hard error.
          reconnectScheduledRef.current = true;
          cleanupResources('connecting');
          scheduleReconnect();
        } else {
          cleanupResources('error');
        }
      }
    },
    [
      applyMixerGains,
      cleanupResources,
      clearAudioBuffer,
      computeGains,
      scheduleDubAudioChunk,
      scheduleReconnect,
    ]
  );

  useEffect(() => {
    startSessionRef.current = startSession;
  }, [startSession]);

  const reconfigureSession = useCallback(
    (config: Omit<SessionConfig, 'sourceType'>) => {
      if (configRef.current) {
        configRef.current = { ...configRef.current, ...config };
      }
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      isSessionReadyRef.current = false;
      clearAudioBuffer();
      setStatus('connecting');
      ws.send(
        JSON.stringify({
          type: 'config',
          sourceLanguage: config.sourceLanguage,
          targetLanguage: config.targetLanguage,
          voiceMode: config.voiceMode,
          voiceName: config.voiceName,
        })
      );
    },
    [clearAudioBuffer]
  );

  useEffect(() => {
    return () => {
      intentionalCloseRef.current = true;
      reconnectScheduledRef.current = false;
      configRef.current = null;
      if (reconnectTimerRef.current !== null) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      cleanupResources('idle');
    };
  }, [cleanupResources]);

  return {
    status,
    errorMessage,
    isDisplayPolicyBlocked,
    sourceLabel,
    activeSourceType,
    inputLevel,
    outputLevel,
    isDucking,
    balance,
    setBalance,
    monitorMicAudio,
    setMonitorMicAudio,
    latencyMs,
    bufferDepthMs,
    startSession,
    stopSession,
    reconfigureSession,
    clearAudioBuffer,
    clearError,
  };
}
