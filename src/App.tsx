import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ExternalLink,
  Headphones,
  Mic,
  Monitor,
  Power,
  RefreshCw,
  X,
} from 'lucide-react';
import { VuMeter } from './components/VuMeter';
import {
  type AudioSourceType,
  useMarketDubSession,
} from './hooks/useMarketDubSession';
import {
  ANNOUNCER_VOICES,
  LANGUAGE_OPTIONS,
  type LanguageCode,
  pickFallbackTargetLanguage,
  type VoiceMode,
} from './lib/translationConfig';

export default function App() {
  const [sourceType, setSourceType] = useState<AudioSourceType>('tab');
  const [sourceLanguage, setSourceLanguage] = useState<LanguageCode>('en');
  const [targetLanguage, setTargetLanguage] = useState<LanguageCode>('es');
  const [voiceMode, setVoiceMode] = useState<VoiceMode>('replica');
  const [voiceName, setVoiceName] = useState<string>('Charon');

  const {
    status,
    errorMessage,
    isDisplayPolicyBlocked,
    inputLevel,
    outputLevel,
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
  } = useMarketDubSession();

  const isBusy = status === 'capturing' || status === 'connecting';
  const isLive = status === 'live';
  const isActive = isLive || isBusy;

  // Enforce: target/output language can never match the spoken source language
  const availableTargetLanguages = useMemo(
    () => LANGUAGE_OPTIONS.filter((lang) => lang.code !== sourceLanguage),
    [sourceLanguage]
  );

  const handleToggleConnection = () => {
    if (isActive) {
      stopSession();
    } else {
      startSession({
        sourceType,
        sourceLanguage,
        targetLanguage,
        voiceMode,
        voiceName,
      });
    }
  };

  const handleSourceLanguageChange = (nextSource: LanguageCode) => {
    setSourceLanguage(nextSource);
    const nextTarget =
      nextSource === targetLanguage
        ? pickFallbackTargetLanguage(nextSource)
        : targetLanguage;
    if (nextTarget !== targetLanguage) {
      setTargetLanguage(nextTarget);
    }
    if (isLive) {
      reconfigureSession({
        sourceLanguage: nextSource,
        targetLanguage: nextTarget,
        voiceMode,
        voiceName,
      });
    }
  };

  const handleTargetLanguageChange = (nextTarget: LanguageCode) => {
    if (nextTarget === sourceLanguage) return;
    setTargetLanguage(nextTarget);
    if (isLive) {
      reconfigureSession({
        sourceLanguage,
        targetLanguage: nextTarget,
        voiceMode,
        voiceName,
      });
    }
  };

  const handleVoiceModeChange = (nextMode: VoiceMode) => {
    setVoiceMode(nextMode);
    if (isLive) {
      reconfigureSession({
        sourceLanguage,
        targetLanguage,
        voiceMode: nextMode,
        voiceName,
      });
    }
  };

  const handleVoiceNameChange = (nextVoice: string) => {
    setVoiceName(nextVoice);
    if (isLive && voiceMode === 'announcer') {
      reconfigureSession({
        sourceLanguage,
        targetLanguage,
        voiceMode,
        voiceName: nextVoice,
      });
    }
  };

  const latencyColor =
    !isLive || latencyMs === null
      ? 'text-[#7D8898]'
      : latencyMs <= 650
      ? 'text-[#10B981]'
      : latencyMs <= 1200
      ? 'text-[#F59E0B]'
      : 'text-[#EF4444]';

  return (
    <div className="min-h-screen bg-[#080A0D] text-[#E6EDF3] flex flex-col">
      {/* Minimal Single-Row Header */}
      <header className="border-b border-[#171D26] bg-[#0B0E13]">
        <div className="max-w-[980px] mx-auto px-5 h-14 flex items-center justify-between gap-6">
          <div className="flex items-baseline gap-2.5 min-w-0">
            <span className="text-base font-bold font-display tracking-tight text-[#E6EDF3] whitespace-nowrap shrink-0">
              MarketDub Live
            </span>
            <span className="text-[#394454]" aria-hidden="true">
              ·
            </span>
            <span className="text-xs font-medium text-[#10B981] whitespace-nowrap shrink-0">
              Audio doblado con IA
            </span>
          </div>

          <div className="flex items-center gap-3.5 text-xs font-mono-tabular shrink-0">
            <div className="flex items-center gap-2">
              {isLive && (
                <span className="inline-block w-2 h-2 rounded-full bg-[#10B981] animate-pulse" />
              )}
              <span
                className={
                  isLive
                    ? 'text-[#10B981]'
                    : isBusy
                    ? 'text-[#F59E0B]'
                    : status === 'error'
                    ? 'text-[#EF4444]'
                    : 'text-[#7D8898]'
                }
              >
                {status === 'live'
                  ? 'EN VIVO'
                  : status === 'capturing'
                  ? 'CAPTURANDO'
                  : status === 'connecting'
                  ? 'CONECTANDO'
                  : status === 'error'
                  ? 'ERROR'
                  : 'LISTO'}
              </span>
              <span className="text-[#394454]" aria-hidden="true">
                ·
              </span>
              <span className={latencyColor}>
                {isLive && latencyMs !== null ? `${latencyMs} ms` : '-- ms'}
              </span>
            </div>

            <button
              type="button"
              onClick={clearAudioBuffer}
              disabled={!isLive}
              title="Vaciar cola de reproducción manualmente"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-sans font-medium rounded border transition-colors whitespace-nowrap shrink-0 disabled:opacity-35 disabled:pointer-events-none ${
                isLive && bufferDepthMs > 500
                  ? 'border-[#F59E0B]/70 bg-[#1F1A11] text-[#FCD34D] hover:bg-[#2A2215]'
                  : 'border-[#242D3B] bg-[#131822] text-[#C9D2DE] hover:text-[#E6EDF3] hover:border-[#364458]'
              }`}
            >
              <RefreshCw className="w-3 h-3 text-[#F59E0B]" />
              Sincronizar
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[980px] w-full mx-auto px-5 py-8 flex flex-col justify-center gap-4">
        {errorMessage && (
          <div
            role="alert"
            className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 bg-[#1A1114] border border-[#532128] rounded-lg text-xs text-[#FCA5A5]"
          >
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
              <div className="space-y-2 min-w-0">
                <p className="text-[#FECACA]">{errorMessage}</p>
                {isDisplayPolicyBlocked && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSourceType('mic');
                        clearError();
                        startSession({
                          sourceType: 'mic',
                          sourceLanguage,
                          targetLanguage,
                          voiceMode,
                          voiceName,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border border-[#F59E0B]/50 bg-[#251E14] text-[#FCD34D] hover:bg-[#312719] transition-colors whitespace-nowrap shrink-0"
                    >
                      <Mic className="w-3 h-3" />
                      Cambiar a Micrófono
                    </button>
                    <a
                      href={window.location.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border border-[#364152] bg-[#131822] text-[#E6EDF3] hover:bg-[#1B2230] transition-colors whitespace-nowrap shrink-0"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Abrir en pestaña nueva
                    </a>
                  </div>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={clearError}
              aria-label="Cerrar alerta"
              className="p-0.5 text-[#F87171] hover:text-[#FECACA] shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Single Ultra-Minimalist Console */}
        <section className="bg-[#0E1117] border border-[#1B222D] rounded-lg p-5 space-y-5">
          {/* 4-Control Matrix: Fuente, Idioma origen, Idioma destino (!= origen), Voz */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Source */}
            <div className="space-y-1.5">
              <span className="block text-[11px] font-medium text-[#7D8898]">
                Fuente
              </span>
              <div className="grid grid-cols-2 gap-1 p-0.5 bg-[#080B0F] border border-[#1B222D] rounded-md">
                <button
                  type="button"
                  disabled={isActive}
                  onClick={() => setSourceType('tab')}
                  className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                    sourceType === 'tab'
                      ? 'bg-[#17202C] text-[#E6EDF3]'
                      : 'text-[#7D8898] hover:text-[#C9D2DE]'
                  }`}
                >
                  <Monitor className="w-3.5 h-3.5 text-[#10B981]" />
                  Pestaña
                </button>
                <button
                  type="button"
                  disabled={isActive}
                  onClick={() => setSourceType('mic')}
                  className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                    sourceType === 'mic'
                      ? 'bg-[#17202C] text-[#E6EDF3]'
                      : 'text-[#7D8898] hover:text-[#C9D2DE]'
                  }`}
                >
                  <Mic className="w-3.5 h-3.5 text-[#F59E0B]" />
                  Micrófono
                </button>
              </div>
            </div>

            {/* Source Language (Audio spoken) */}
            <div className="space-y-1.5">
              <label
                htmlFor="source-lang-select"
                className="block text-[11px] font-medium text-[#7D8898]"
              >
                Idioma origen (audio)
              </label>
              <div className="relative">
                <select
                  id="source-lang-select"
                  value={sourceLanguage}
                  onChange={(e) =>
                    handleSourceLanguageChange(e.target.value as LanguageCode)
                  }
                  className="w-full h-[38px] pl-3 pr-8 text-xs font-medium appearance-none bg-[#080B0F] border border-[#1B222D] rounded-md text-[#E6EDF3] focus:outline-none focus:border-[#F59E0B] cursor-pointer"
                >
                  {LANGUAGE_OPTIONS.map((lang) => (
                    <option
                      key={lang.code}
                      value={lang.code}
                      className="bg-[#0E1117]"
                    >
                      {lang.label}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#7D8898] pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            {/* Target Language (Cannot equal sourceLanguage) */}
            <div className="space-y-1.5">
              <label
                htmlFor="target-lang-select"
                className="block text-[11px] font-medium text-[#7D8898]"
              >
                Idioma destino (salida)
              </label>
              <div className="relative">
                <select
                  id="target-lang-select"
                  value={targetLanguage}
                  onChange={(e) =>
                    handleTargetLanguageChange(e.target.value as LanguageCode)
                  }
                  className="w-full h-[38px] pl-3 pr-8 text-xs font-medium appearance-none bg-[#080B0F] border border-[#1B222D] rounded-md text-[#E6EDF3] focus:outline-none focus:border-[#10B981] cursor-pointer"
                >
                  {availableTargetLanguages.map((lang) => (
                    <option
                      key={lang.code}
                      value={lang.code}
                      className="bg-[#0E1117]"
                    >
                      {lang.label}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#7D8898] pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            {/* Voice Mode */}
            <div className="space-y-1.5">
              <span className="block text-[11px] font-medium text-[#7D8898]">
                Voz
              </span>
              <div className="flex items-center gap-1.5">
                <div className="flex-1 grid grid-cols-2 gap-1 p-0.5 bg-[#080B0F] border border-[#1B222D] rounded-md">
                  <button
                    type="button"
                    onClick={() => handleVoiceModeChange('replica')}
                    className={`py-2 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                      voiceMode === 'replica'
                        ? 'bg-[#17202C] text-[#E6EDF3]'
                        : 'text-[#7D8898] hover:text-[#C9D2DE]'
                    }`}
                  >
                    Réplica
                  </button>
                  <button
                    type="button"
                    onClick={() => handleVoiceModeChange('announcer')}
                    className={`py-2 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                      voiceMode === 'announcer'
                        ? 'bg-[#17202C] text-[#E6EDF3]'
                        : 'text-[#7D8898] hover:text-[#C9D2DE]'
                    }`}
                  >
                    Locutor
                  </button>
                </div>

                {voiceMode === 'announcer' && (
                  <div className="relative">
                    <select
                      aria-label="Voz de locutor"
                      value={voiceName}
                      onChange={(e) => handleVoiceNameChange(e.target.value)}
                      className="h-[38px] pl-2.5 pr-7 text-xs font-medium appearance-none bg-[#080B0F] border border-[#1B222D] rounded-md text-[#E6EDF3] focus:outline-none focus:border-[#F59E0B] cursor-pointer"
                    >
                      {ANNOUNCER_VOICES.map((v) => (
                        <option key={v.id} value={v.id} className="bg-[#0E1117]">
                          {v.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 text-[#7D8898] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Focal Strip: Big Connect/Stop Button + Live Input/Output VU Meters */}
          <div className="pt-4 border-t border-[#171D26] flex flex-col md:flex-row md:items-center gap-5">
            <button
              type="button"
              onClick={handleToggleConnection}
              className={`inline-flex items-center justify-center gap-2.5 px-7 py-3.5 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 ${
                isActive
                  ? 'bg-[#DC2626] hover:bg-[#B91C1C] text-white focus-visible:outline-[#EF4444]'
                  : 'bg-[#10B981] hover:bg-[#059669] text-[#04120D] focus-visible:outline-[#10B981]'
              }`}
            >
              <Power className="w-4 h-4" />
              {isBusy
                ? 'Conectando...'
                : isLive
                ? 'Detener Doblaje'
                : 'Conectar Doblaje'}
            </button>

            <div className="flex-1 space-y-2 min-w-0">
              <VuMeter
                label="Entrada"
                level={inputLevel}
                accent="amber"
                active={isActive}
              />
              <VuMeter
                label="Salida IA"
                level={outputLevel}
                accent="emerald"
                active={isActive}
              />
            </div>
          </div>

          {/* Clean Balance Slider: Original vs Doblaje */}
          <div className="pt-4 border-t border-[#171D26] flex items-center gap-3.5">
            <span className="text-[11px] font-medium text-[#7D8898] whitespace-nowrap shrink-0">
              Original
            </span>
            <div className="relative flex-1 h-6 flex items-center min-w-0">
              <div className="w-full h-1.5 rounded-full bg-[#19202B] border border-[#263142] overflow-hidden">
                <div
                  className="h-full bg-[#10B981] rounded-full"
                  style={{ width: `${balance}%` }}
                />
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-4 rounded-[3px] bg-[#10B981] border border-[#6EE7B7] shadow-sm"
                style={{ left: `${balance}%` }}
              />
              <input
                aria-label="Audio Original vs Voz Doblada"
                type="range"
                min={0}
                max={100}
                step={1}
                value={balance}
                onChange={(e) => setBalance(Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
            <span className="text-[11px] font-medium text-[#10B981] whitespace-nowrap shrink-0">
              Doblaje
            </span>

            {sourceType === 'mic' && (
              <button
                type="button"
                onClick={() => setMonitorMicAudio((v) => !v)}
                aria-label="Retorno de micrófono"
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border transition-colors shrink-0 ${
                  monitorMicAudio
                    ? 'border-[#F59E0B]/60 text-[#F59E0B]'
                    : 'border-[#1B222D] text-[#7D8898] hover:text-[#C9D2DE]'
                }`}
              >
                <Headphones className="w-3 h-3" />
                {monitorMicAudio ? 'Retorno ON' : 'Retorno OFF'}
              </button>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
