export type ThemePaletteId = '01' | '02' | '04' | '05' | '07';
export type ThemeTint = 'light' | 'standard';
export type ThemeMaterialMode = 'solid' | 'tinted' | 'high-contrast';
export type ThemeContrastBasis =
  | 'solid-surface'
  | 'known-backdrop'
  | 'local-text-backing'
  | 'high-contrast';

export interface ThemePaletteDefinition {
  id: ThemePaletteId;
  name: string;
  baseHex: string;
  secondaryHex: string;
  accentHex: string;
  polarity: 'light' | 'dark';
}

export interface ThemeSelection {
  paletteId: ThemePaletteId;
  tint: ThemeTint;
}

export interface ThemeStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ThemeReadResult {
  theme: ThemeSelection;
  source: 'v2' | 'v1' | 'default';
  recoveredFields: Array<'paletteId' | 'tint'>;
  error?: string;
}

export interface ThemeSaveResult {
  ok: boolean;
  theme: ThemeSelection;
  error?: string;
}

export interface MaterialContext {
  backgroundHex?: string;
  backdropSupported?: boolean;
  hasContrastEvidence?: boolean;
  nativeDwmAttempted?: boolean;
  highContrast?: boolean;
  forcedColors?: boolean;
}

export interface ResolvedMaterial {
  mode: ThemeMaterialMode;
  targetTintStrength: number;
  opacity: number;
  contrastAdjusted: boolean;
  provisionalNativeMaterial: boolean;
  physicalGlassProven: boolean;
  contrastBasis: ThemeContrastBasis;
  surfaceHex: string;
  compositedHex: string;
  surfaceRaisedHex: string;
  headerHex: string;
  slotHex: string;
  borderHex: string;
  textHex: string;
  mutedTextHex: string;
  onSecondaryHex: string;
  onAccentHex: string;
  contrastRatio: number;
  reason: string;
  cssVars: Record<string, string>;
}

export const THEME_STORAGE_KEY_V2 = 'litorbit.theme.v2';
export const THEME_STORAGE_KEY_V1 = 'litorbit.theme.v1';

export const THEME_TINT_STRENGTH: Record<ThemeTint, number> = {
  light: 0.38,
  standard: 0.57,
};

export const THEME_TINT_LABELS: Record<ThemeTint, string> = {
  light: '轻染',
  standard: '标准',
};

export const THEME_PALETTES: readonly ThemePaletteDefinition[] = [
  {
    id: '01',
    name: '冰晴蓝',
    baseHex: '#74C7F5',
    secondaryHex: '#1A45B8',
    accentHex: '#FF6B9D',
    polarity: 'light',
  },
  {
    id: '02',
    name: '深翡翠',
    baseHex: '#0F524C',
    secondaryHex: '#1E7E74',
    accentHex: '#FF5A1F',
    polarity: 'dark',
  },
  {
    id: '04',
    name: '冷雾蓝',
    baseHex: '#D2E2EE',
    secondaryHex: '#15294A',
    accentHex: '#FF2414',
    polarity: 'light',
  },
  {
    id: '05',
    name: '薄荷绿',
    baseHex: '#CBF1E0',
    secondaryHex: '#0E3B32',
    accentHex: '#7B3FF2',
    polarity: 'light',
  },
  {
    id: '07',
    name: '晨雾蓝',
    baseHex: '#C9E2F6',
    secondaryHex: '#038DEC',
    accentHex: '#F5A623',
    polarity: 'light',
  },
] as const;

export const THEME_PALETTE_IDS: readonly ThemePaletteId[] = THEME_PALETTES.map((p) => p.id);

export const THEME_TINTS: readonly ThemeTint[] = ['light', 'standard'] as const;

export const DEFAULT_THEME: ThemeSelection = {
  paletteId: '04',
  tint: 'standard',
};

const PALETTE_BY_ID: Record<ThemePaletteId, ThemePaletteDefinition> = {
  '01': THEME_PALETTES[0],
  '02': THEME_PALETTES[1],
  '04': THEME_PALETTES[2],
  '05': THEME_PALETTES[3],
  '07': THEME_PALETTES[4],
};

const HEX_PATTERN = /^#([0-9a-fA-F]{6})$/;
const MIN_TEXT_CONTRAST = 4.5;
const MIN_MUTED_CONTRAST = 4.5;

const LIGHT_NEUTRAL_CANVAS = '#F5F8FB';
const DARK_NEUTRAL_CANVAS = '#0D1516';
const LIGHT_INK = '#F4F7FA';
const DARK_INK = '#101A26';

export function getThemePalette(paletteId: ThemePaletteId): ThemePaletteDefinition {
  return isPaletteId(paletteId) ? PALETTE_BY_ID[paletteId] : PALETTE_BY_ID[DEFAULT_THEME.paletteId];
}

function isPaletteId(value: unknown): value is ThemePaletteId {
  return (
    value === '01' ||
    value === '02' ||
    value === '04' ||
    value === '05' ||
    value === '07'
  );
}

function isTint(value: unknown): value is ThemeTint {
  return value === 'light' || value === 'standard';
}

function normalizePaletteField(value: unknown): ThemePaletteId | null {
  if (isPaletteId(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (isPaletteId(trimmed)) return trimmed;
    const byName = THEME_PALETTES.find((entry) => entry.name === trimmed);
    if (byName) return byName.id;
  }
  return null;
}

function normalizeTintField(value: unknown): ThemeTint | null {
  if (isTint(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (isTint(trimmed)) return trimmed;
  }
  return null;
}

export function normalizeTheme(raw: unknown): ThemeSelection {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_THEME };
  }
  const record = raw as Record<string, unknown>;
  const paletteCandidate = record.paletteId ?? record.palette;
  const tintCandidate = record.tint ?? record.strength;

  const paletteId = normalizePaletteField(paletteCandidate) ?? DEFAULT_THEME.paletteId;
  const tint = normalizeTintField(tintCandidate) ?? DEFAULT_THEME.tint;

  return { paletteId, tint };
}

function resolveDefaultStorage(): ThemeStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function readTheme(storage?: ThemeStorageLike | null): ThemeReadResult {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) {
    return {
      theme: { ...DEFAULT_THEME },
      source: 'default',
      recoveredFields: [],
      error: 'Theme storage unavailable; using default theme.',
    };
  }

  let rawV2: string | null = null;
  try {
    rawV2 = target.getItem(THEME_STORAGE_KEY_V2);
  } catch (err) {
    return {
      theme: { ...DEFAULT_THEME },
      source: 'default',
      recoveredFields: ['paletteId', 'tint'],
      error: `Failed to read ${THEME_STORAGE_KEY_V2}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (rawV2 !== null) {
    const parsed = parseJsonObject(rawV2);
    if (!parsed) {
      return {
        theme: { ...DEFAULT_THEME },
        source: 'default',
        recoveredFields: ['paletteId', 'tint'],
        error: `Invalid JSON in ${THEME_STORAGE_KEY_V2}; fell back to defaults.`,
      };
    }
    const paletteValid = normalizePaletteField(parsed.paletteId ?? parsed.palette);
    const tintValid = normalizeTintField(parsed.tint ?? parsed.strength);
    const recoveredFields: Array<'paletteId' | 'tint'> = [];
    if (!paletteValid) recoveredFields.push('paletteId');
    if (!tintValid) recoveredFields.push('tint');
    return {
      theme: {
        paletteId: paletteValid ?? DEFAULT_THEME.paletteId,
        tint: tintValid ?? DEFAULT_THEME.tint,
      },
      source: 'v2',
      recoveredFields,
    };
  }

  // Legacy v1 key is strictly read-only and never deleted or rewritten here.
  let rawV1: string | null = null;
  try {
    rawV1 = target.getItem(THEME_STORAGE_KEY_V1);
  } catch (err) {
    return {
      theme: { ...DEFAULT_THEME },
      source: 'default',
      recoveredFields: ['paletteId', 'tint'],
      error: `Failed to read ${THEME_STORAGE_KEY_V1}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (rawV1 !== null) {
    const parsed = parseJsonObject(rawV1);
    if (!parsed) {
      return {
        theme: { ...DEFAULT_THEME },
        source: 'default',
        recoveredFields: ['paletteId', 'tint'],
        error: `Invalid JSON in ${THEME_STORAGE_KEY_V1}; fell back to defaults.`,
      };
    }
    const paletteValid = normalizePaletteField(parsed.paletteId ?? parsed.palette);
    const tintValid = normalizeTintField(parsed.tint ?? parsed.strength);
    const recoveredFields: Array<'paletteId' | 'tint'> = [];
    if (!paletteValid) recoveredFields.push('paletteId');
    if (!tintValid) recoveredFields.push('tint');
    return {
      theme: {
        paletteId: paletteValid ?? DEFAULT_THEME.paletteId,
        tint: tintValid ?? DEFAULT_THEME.tint,
      },
      source: 'v1',
      recoveredFields,
    };
  }

  return {
    theme: { ...DEFAULT_THEME },
    source: 'default',
    recoveredFields: [],
  };
}

export function saveTheme(
  theme: unknown,
  storage?: ThemeStorageLike | null,
): ThemeSaveResult {
  const normalized = normalizeTheme(theme);
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) {
    return {
      ok: false,
      theme: normalized,
      error: '主题存储不可用，当前选择仅保留在内存中。',
    };
  }

  try {
    target.setItem(THEME_STORAGE_KEY_V2, JSON.stringify(normalized));
    return { ok: true, theme: normalized };
  } catch (err) {
    return {
      ok: false,
      theme: normalized,
      error: `主题保存失败，当前选择仅保留在内存中（${err instanceof Error ? err.message : String(err)}）。`,
    };
  }
}

export function subscribeThemeStorage(listener: (theme: ThemeSelection) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const handler = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY_V2 && event.key !== null) return;
    const loaded = readTheme();
    listener(loaded.theme);
  };
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener('storage', handler);
  };
}

export function isValidHex(hex: unknown): hex is string {
  return typeof hex === 'string' && HEX_PATTERN.test(hex.trim());
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
}

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  const clamped = Math.max(0, Math.min(1, Number(alpha.toFixed(4))));
  return `rgba(${r}, ${g}, ${b}, ${clamped})`;
}

export function blendHex(fgHex: string, bgHex: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const [fr, fg, fb] = hexToRgb(fgHex);
  const [br, bg, bb] = hexToRgb(bgHex);
  return rgbToHex(
    fr * clamped + br * (1 - clamped),
    fg * clamped + bg * (1 - clamped),
    fb * clamped + bb * (1 - clamped),
  );
}

function channelToLinear(value: number): number {
  const srgb = value / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function pickReadableInk(bgHex: string): string {
  return contrastRatio(DARK_INK, bgHex) >= contrastRatio(LIGHT_INK, bgHex) ? DARK_INK : LIGHT_INK;
}

function pickMutedInk(bgHex: string, primaryInk: string): string {
  const ratioTarget = 0.76;
  const candidate = blendHex(primaryInk, bgHex, ratioTarget);
  if (contrastRatio(candidate, bgHex) >= MIN_MUTED_CONTRAST) {
    return candidate;
  }
  return primaryInk;
}

export function resolveMaterial(
  themeInput: ThemeSelection,
  context: MaterialContext = {},
): ResolvedMaterial {
  const theme = normalizeTheme(themeInput);
  const palette = getThemePalette(theme.paletteId);
  const targetTintStrength = THEME_TINT_STRENGTH[theme.tint];

  const onSecondaryHex = pickReadableInk(palette.secondaryHex);
  const onAccentHex = pickReadableInk(palette.accentHex);

  if (context.highContrast || context.forcedColors) {
    const isDark = palette.polarity === 'dark';
    const surfaceHex = isDark ? '#000000' : '#FFFFFF';
    const textHex = isDark ? '#FFFFFF' : '#000000';
    const surfaceRaisedHex = isDark ? '#0A0A0A' : '#F2F2F2';
    const headerHex = isDark ? '#141414' : '#E6E6E6';
    const slotHex = surfaceHex;
    const borderHex = textHex;
    const mutedTextHex = textHex;
    const ratio = contrastRatio(textHex, surfaceHex);
    const cssVars: Record<string, string> = {
      '--theme-raw-base': palette.baseHex,
      '--theme-raw-secondary': palette.secondaryHex,
      '--theme-raw-accent': palette.accentHex,
      '--theme-tint-strength': String(targetTintStrength),
      '--theme-surface-opacity': '1',
      '--theme-app-bg': surfaceHex,
      '--theme-surface': surfaceHex,
      '--theme-text-backing': surfaceHex,
      '--theme-surface-raised': surfaceRaisedHex,
      '--theme-surface-header': headerHex,
      '--theme-slot-bg': slotHex,
      '--theme-border': borderHex,
      '--theme-border-strong': borderHex,
      '--theme-text': textHex,
      '--theme-text-muted': mutedTextHex,
      '--theme-secondary': palette.secondaryHex,
      '--theme-on-secondary': onSecondaryHex,
      '--theme-accent': palette.accentHex,
      '--theme-on-accent': onAccentHex,
      '--theme-focus-ring': textHex,
      '--theme-backdrop-filter': 'none',
    };
    return {
      mode: 'high-contrast',
      targetTintStrength,
      opacity: 1,
      contrastAdjusted: true,
      provisionalNativeMaterial: false,
      physicalGlassProven: false,
      contrastBasis: 'high-contrast',
      surfaceHex,
      compositedHex: surfaceHex,
      surfaceRaisedHex,
      headerHex,
      slotHex,
      borderHex,
      textHex,
      mutedTextHex,
      onSecondaryHex,
      onAccentHex,
      contrastRatio: ratio,
      reason: context.forcedColors ? 'forced-colors-solid' : 'high-contrast-solid',
      cssVars,
    };
  }

  const canAttemptTint =
    context.backdropSupported === true &&
    context.hasContrastEvidence === true &&
    isValidHex(context.backgroundHex);

  if (canAttemptTint) {
    const backgroundHex = context.backgroundHex!.trim().toUpperCase();
    let opacity = targetTintStrength;
    let compositedHex = blendHex(palette.baseHex, backgroundHex, opacity);
    let textHex = pickReadableInk(compositedHex);
    let ratio = contrastRatio(textHex, compositedHex);

    while (ratio < MIN_TEXT_CONTRAST && opacity < 1) {
      opacity = Math.min(1, Number((opacity + 0.05).toFixed(2)));
      compositedHex = blendHex(palette.baseHex, backgroundHex, opacity);
      textHex = pickReadableInk(compositedHex);
      ratio = contrastRatio(textHex, compositedHex);
    }

    const contrastAdjusted = opacity > targetTintStrength;
    const isDarkSurface = relativeLuminance(compositedHex) < 0.35;
    const surfaceRaisedHex = isDarkSurface
      ? blendHex('#FFFFFF', compositedHex, 0.06)
      : blendHex('#FFFFFF', compositedHex, 0.38);
    const headerHex = isDarkSurface
      ? blendHex(palette.secondaryHex, compositedHex, 0.28)
      : blendHex(palette.secondaryHex, compositedHex, 0.14);
    const slotHex = isDarkSurface
      ? blendHex('#FFFFFF', compositedHex, 0.03)
      : blendHex('#FFFFFF', compositedHex, 0.24);
    const borderHex = isDarkSurface
      ? blendHex(palette.secondaryHex, '#FFFFFF', 0.32)
      : blendHex(palette.secondaryHex, compositedHex, 0.38);
    const mutedTextHex = pickMutedInk(compositedHex, textHex);
    const mode: ThemeMaterialMode = opacity >= 1 ? 'solid' : 'tinted';

    const surfaceCss = mode === 'solid' ? palette.baseHex : hexToRgba(palette.baseHex, opacity);
    const cssVars: Record<string, string> = {
      '--theme-raw-base': palette.baseHex,
      '--theme-raw-secondary': palette.secondaryHex,
      '--theme-raw-accent': palette.accentHex,
      '--theme-tint-strength': String(targetTintStrength),
      '--theme-surface-opacity': String(opacity),
      '--theme-app-bg': backgroundHex,
      '--theme-surface': surfaceCss,
      '--theme-text-backing': compositedHex,
      '--theme-surface-raised': surfaceRaisedHex,
      '--theme-surface-header': headerHex,
      '--theme-slot-bg': slotHex,
      '--theme-border': borderHex,
      '--theme-border-strong': palette.secondaryHex,
      '--theme-text': textHex,
      '--theme-text-muted': mutedTextHex,
      '--theme-secondary': palette.secondaryHex,
      '--theme-on-secondary': onSecondaryHex,
      '--theme-accent': palette.accentHex,
      '--theme-on-accent': onAccentHex,
      '--theme-focus-ring': palette.secondaryHex,
      '--theme-backdrop-filter': mode === 'tinted' ? 'blur(12px)' : 'none',
    };

    return {
      mode,
      targetTintStrength,
      opacity,
      contrastAdjusted,
      provisionalNativeMaterial: false,
      physicalGlassProven: false,
      contrastBasis: 'known-backdrop',
      surfaceHex: mode === 'solid' ? palette.baseHex : compositedHex,
      compositedHex,
      surfaceRaisedHex,
      headerHex,
      slotHex,
      borderHex,
      textHex,
      mutedTextHex,
      onSecondaryHex,
      onAccentHex,
      contrastRatio: ratio,
      reason: contrastAdjusted ? 'opacity-raised-for-contrast' : 'known-backdrop-tinted',
      cssVars,
    };
  }

  // Provisional native DWM tint path: HRESULT >= 0 only indicates the native
  // attribute call did not fail. It never proves physical blur, hit-through, or
  // contrast against an unknown wallpaper. Use an opaque local text backing so
  // text and controls remain readable without inventing wallpaper samples.
  if (context.nativeDwmAttempted === true) {
    const neutralCanvas = palette.polarity === 'dark' ? DARK_NEUTRAL_CANVAS : LIGHT_NEUTRAL_CANVAS;
    const textBackingHex = blendHex(palette.baseHex, neutralCanvas, targetTintStrength);
    const textHex = pickReadableInk(textBackingHex);
    const mutedTextHex = pickMutedInk(textBackingHex, textHex);
    const isDarkSurface = relativeLuminance(textBackingHex) < 0.35;
    const surfaceRaisedHex = isDarkSurface
      ? blendHex('#FFFFFF', textBackingHex, 0.07)
      : blendHex('#FFFFFF', textBackingHex, 0.45);
    const headerHex = isDarkSurface
      ? blendHex(palette.secondaryHex, textBackingHex, 0.32)
      : blendHex(palette.secondaryHex, textBackingHex, 0.14);
    const slotHex = isDarkSurface
      ? blendHex('#FFFFFF', textBackingHex, 0.03)
      : blendHex('#FFFFFF', textBackingHex, 0.25);
    const borderHex = isDarkSurface
      ? blendHex(palette.secondaryHex, '#FFFFFF', 0.35)
      : blendHex(palette.secondaryHex, textBackingHex, 0.36);
    const ratio = contrastRatio(textHex, textBackingHex);
    const surfaceCss = hexToRgba(palette.baseHex, targetTintStrength);

    const cssVars: Record<string, string> = {
      '--theme-raw-base': palette.baseHex,
      '--theme-raw-secondary': palette.secondaryHex,
      '--theme-raw-accent': palette.accentHex,
      '--theme-tint-strength': String(targetTintStrength),
      '--theme-surface-opacity': String(targetTintStrength),
      '--theme-app-bg': 'transparent',
      '--theme-surface': surfaceCss,
      '--theme-text-backing': textBackingHex,
      '--theme-surface-raised': surfaceRaisedHex,
      '--theme-surface-header': headerHex,
      '--theme-slot-bg': slotHex,
      '--theme-border': borderHex,
      '--theme-border-strong': palette.secondaryHex,
      '--theme-text': textHex,
      '--theme-text-muted': mutedTextHex,
      '--theme-secondary': palette.secondaryHex,
      '--theme-on-secondary': onSecondaryHex,
      '--theme-accent': palette.accentHex,
      '--theme-on-accent': onAccentHex,
      '--theme-focus-ring': palette.secondaryHex,
      '--theme-backdrop-filter': 'none',
    };

    return {
      mode: 'tinted',
      targetTintStrength,
      opacity: targetTintStrength,
      contrastAdjusted: false,
      provisionalNativeMaterial: true,
      physicalGlassProven: false,
      contrastBasis: 'local-text-backing',
      surfaceHex: textBackingHex,
      compositedHex: textBackingHex,
      surfaceRaisedHex,
      headerHex,
      slotHex,
      borderHex,
      textHex,
      mutedTextHex,
      onSecondaryHex,
      onAccentHex,
      contrastRatio: ratio,
      reason: 'provisional-native-dwm-tint',
      cssVars,
    };
  }

  // Unknown material or missing contrast evidence: safe opaque solid fallback.
  const neutralCanvas = palette.polarity === 'dark' ? DARK_NEUTRAL_CANVAS : LIGHT_NEUTRAL_CANVAS;
  const surfaceHex = blendHex(palette.baseHex, neutralCanvas, targetTintStrength);
  const textHex = pickReadableInk(surfaceHex);
  const mutedTextHex = pickMutedInk(surfaceHex, textHex);
  const isDarkSurface = relativeLuminance(surfaceHex) < 0.35;
  const surfaceRaisedHex = isDarkSurface
    ? blendHex('#FFFFFF', surfaceHex, 0.07)
    : blendHex('#FFFFFF', surfaceHex, 0.45);
  const headerHex = isDarkSurface
    ? blendHex(palette.secondaryHex, surfaceHex, 0.32)
    : blendHex(palette.secondaryHex, surfaceHex, 0.14);
  const slotHex = isDarkSurface
    ? blendHex('#FFFFFF', surfaceHex, 0.03)
    : blendHex('#FFFFFF', surfaceHex, 0.25);
  const borderHex = isDarkSurface
    ? blendHex(palette.secondaryHex, '#FFFFFF', 0.35)
    : blendHex(palette.secondaryHex, surfaceHex, 0.36);
  const ratio = contrastRatio(textHex, surfaceHex);

  const cssVars: Record<string, string> = {
    '--theme-raw-base': palette.baseHex,
    '--theme-raw-secondary': palette.secondaryHex,
    '--theme-raw-accent': palette.accentHex,
    '--theme-tint-strength': String(targetTintStrength),
    '--theme-surface-opacity': '1',
    '--theme-app-bg': isDarkSurface ? blendHex('#000000', surfaceHex, 0.28) : blendHex('#FFFFFF', surfaceHex, 0.22),
    '--theme-surface': surfaceHex,
    '--theme-text-backing': surfaceHex,
    '--theme-surface-raised': surfaceRaisedHex,
    '--theme-surface-header': headerHex,
    '--theme-slot-bg': slotHex,
    '--theme-border': borderHex,
    '--theme-border-strong': palette.secondaryHex,
    '--theme-text': textHex,
    '--theme-text-muted': mutedTextHex,
    '--theme-secondary': palette.secondaryHex,
    '--theme-on-secondary': onSecondaryHex,
    '--theme-accent': palette.accentHex,
    '--theme-on-accent': onAccentHex,
    '--theme-focus-ring': palette.secondaryHex,
    '--theme-backdrop-filter': 'none',
  };

  return {
    mode: 'solid',
    targetTintStrength,
    opacity: 1,
    contrastAdjusted: false,
    provisionalNativeMaterial: false,
    physicalGlassProven: false,
    contrastBasis: 'solid-surface',
    surfaceHex,
    compositedHex: surfaceHex,
    surfaceRaisedHex,
    headerHex,
    slotHex,
    borderHex,
    textHex,
    mutedTextHex,
    onSecondaryHex,
    onAccentHex,
    contrastRatio: ratio,
    reason: 'solid-fallback-unknown-material',
    cssVars,
  };
}
