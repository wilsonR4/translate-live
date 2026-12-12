export type LanguageCode =
  | 'es'
  | 'en'
  | 'pt'
  | 'de'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'ar'
  | 'zh-CN'
  | 'zh-TW'
  | 'hi';

export type VoiceMode = 'replica' | 'announcer';

export interface LanguageOption {
  code: LanguageCode;
  label: string;
  englishName: string;
}

export const LANGUAGE_OPTIONS: LanguageOption[] = [
  { code: 'es', label: 'Español', englishName: 'Spanish' },
  { code: 'en', label: 'Inglés', englishName: 'English' },
  { code: 'pt', label: 'Portugués', englishName: 'Portuguese' },
  { code: 'de', label: 'Alemán', englishName: 'German' },
  { code: 'ja', label: 'Japonés', englishName: 'Japanese' },
  { code: 'ko', label: 'Coreano', englishName: 'Korean' },
  { code: 'fr', label: 'Francés', englishName: 'French' },
  { code: 'ar', label: 'Árabe', englishName: 'Arabic' },
  {
    code: 'zh-CN',
    label: 'Chino Mandarín (Simplificado)',
    englishName: 'Simplified Mandarin Chinese',
  },
  {
    code: 'zh-TW',
    label: 'Chino Mandarín (Tradicional)',
    englishName: 'Traditional Mandarin Chinese',
  },
  { code: 'hi', label: 'Hindi', englishName: 'Hindi' },
];

export const ANNOUNCER_VOICES: Array<{
  id: string;
  label: string;
}> = [
  { id: 'Charon', label: 'Charon' },
  { id: 'Kore', label: 'Kore' },
  { id: 'Fenrir', label: 'Fenrir' },
  { id: 'Zephyr', label: 'Zephyr' },
];

const VALID_LANGUAGE_CODES = new Set<LanguageCode>(
  LANGUAGE_OPTIONS.map((l) => l.code)
);

export function isValidLanguageCode(value: unknown): value is LanguageCode {
  return typeof value === 'string' && VALID_LANGUAGE_CODES.has(value as LanguageCode);
}

export function pickFallbackTargetLanguage(
  sourceLanguage: LanguageCode
): LanguageCode {
  if (sourceLanguage !== 'es') return 'es';
  return 'en';
}

export function buildGlobalTranslationInstruction(
  sourceLanguage: LanguageCode,
  targetLanguage: LanguageCode
): string {
  const sourceName =
    LANGUAGE_OPTIONS.find((l) => l.code === sourceLanguage)?.englishName ??
    'English';
  const targetName =
    LANGUAGE_OPTIONS.find((l) => l.code === targetLanguage)?.englishName ??
    'Spanish';

  return [
    `Simultaneous live interpreter translating spoken ${sourceName} into ${targetName}.`,
    `Translate immediately clause-by-clause in short, crisp, natural phrasing so output stays tightly synchronized with live audio. Never wait for long paragraphs.`,
    `Keep tickers, numbers, proper nouns, brand names, and standard acronyms or technical terms intact.`,
    `Adapt colloquialisms and idioms directly into natural ${targetName} without explaining them.`,
    `Output ONLY the direct translation. Zero greetings, filler, or commentary.`,
  ].join(' ');
}
