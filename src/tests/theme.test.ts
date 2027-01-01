import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME,
  THEME_PALETTES,
  THEME_PALETTE_IDS,
  THEME_STORAGE_KEY_V1,
  THEME_STORAGE_KEY_V2,
  THEME_TINTS,
  THEME_TINT_STRENGTH,
  contrastRatio,
  getThemePalette,
  normalizeTheme,
  readTheme,
  resolveMaterial,
  saveTheme,
  type ThemePaletteId,
  type ThemeStorageLike,
} from '../theme';

function createMemoryStorage(initial: Record<string, string> = {}): ThemeStorageLike & {
  dump(): Record<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key) {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    setItem(key, value) {
      data.set(key, value);
    },
    dump() {
      return Object.fromEntries(data.entries());
    },
  };
}

describe('theme contract', () => {
  it('preserves exact raw HEX values and defaults to 04 standard', () => {
    expect(DEFAULT_THEME).toEqual({ paletteId: '04', tint: 'standard' });
    expect(THEME_TINT_STRENGTH).toEqual({ light: 0.38, standard: 0.57 });

    expect(
      THEME_PALETTES.map((p) => [p.id, p.name, p.baseHex, p.secondaryHex, p.accentHex]),
    ).toEqual([
      ['01', '冰晴蓝', '#74C7F5', '#1A45B8', '#FF6B9D'],
      ['02', '深翡翠', '#0F524C', '#1E7E74', '#FF5A1F'],
      ['04', '冷雾蓝', '#D2E2EE', '#15294A', '#FF2414'],
      ['05', '薄荷绿', '#CBF1E0', '#0E3B32', '#7B3FF2'],
      ['07', '晨雾蓝', '#C9E2F6', '#038DEC', '#F5A623'],
    ]);
  });

  it('resolves all ten palette x tint combinations safely with AA contrast', () => {
    expect(THEME_PALETTE_IDS.length * THEME_TINTS.length).toBe(10);

    for (const paletteId of THEME_PALETTE_IDS) {
      for (const tint of THEME_TINTS) {
        const material = resolveMaterial({ paletteId, tint });
        expect(material.mode).toBe('solid');
        expect(material.opacity).toBe(1);
        expect(material.targetTintStrength).toBe(THEME_TINT_STRENGTH[tint]);
        expect(material.contrastRatio).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(material.textHex, material.surfaceHex)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(material.mutedTextHex, material.surfaceHex)).toBeGreaterThanOrEqual(
          4.5,
        );
        expect(
          contrastRatio(material.onSecondaryHex, material.cssVars['--theme-secondary']),
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('normalizes invalid fields independently and falls back to defaults', () => {
    expect(normalizeTheme(null)).toEqual(DEFAULT_THEME);
    expect(normalizeTheme('invalid')).toEqual(DEFAULT_THEME);
    expect(normalizeTheme({ paletteId: '99', tint: 'light' })).toEqual({
      paletteId: '04',
      tint: 'light',
    });
    expect(normalizeTheme({ paletteId: '02', tint: 'ultra' })).toEqual({
      paletteId: '02',
      tint: 'standard',
    });
    expect(normalizeTheme({ palette: '05', strength: 'light' })).toEqual({
      paletteId: '05',
      tint: 'light',
    });
  });

  it('reads legacy v1 read-only without deleting it and prioritizes v2', () => {
    const v1Only = createMemoryStorage({
      [THEME_STORAGE_KEY_V1]: JSON.stringify({ paletteId: '05', tint: 'light' }),
    });
    const fromV1 = readTheme(v1Only);
    expect(fromV1.source).toBe('v1');
    expect(fromV1.theme).toEqual({ paletteId: '05', tint: 'light' });
    expect(fromV1.recoveredFields).toEqual([]);
    // v1 key remains untouched
    expect(v1Only.getItem(THEME_STORAGE_KEY_V1)).not.toBeNull();

    const saveRes = saveTheme({ paletteId: '02', tint: 'standard' }, v1Only);
    expect(saveRes.ok).toBe(true);
    expect(v1Only.getItem(THEME_STORAGE_KEY_V1)).not.toBeNull();
    expect(readTheme(v1Only)).toMatchObject({
      source: 'v2',
      theme: { paletteId: '02', tint: 'standard' },
    });
  });

  it('falls back per-field on corrupt or partially invalid v2 entries', () => {
    const partial = createMemoryStorage({
      [THEME_STORAGE_KEY_V2]: JSON.stringify({ paletteId: '07', tint: 'bogus' }),
    });
    const partialRes = readTheme(partial);
    expect(partialRes.source).toBe('v2');
    expect(partialRes.theme).toEqual({ paletteId: '07', tint: 'standard' });
    expect(partialRes.recoveredFields).toEqual(['tint']);

    const corrupt = createMemoryStorage({
      [THEME_STORAGE_KEY_V2]: '{not-json',
    });
    const corruptRes = readTheme(corrupt);
    expect(corruptRes.source).toBe('default');
    expect(corruptRes.theme).toEqual(DEFAULT_THEME);
    expect(corruptRes.error).toBeDefined();
  });

  it('handles storage read/write exceptions gracefully and preserves theme choice', () => {
    const throwingStorage: ThemeStorageLike = {
      getItem() {
        throw new Error('storage read denied');
      },
      setItem() {
        throw new Error('quota exceeded');
      },
    };

    const readRes = readTheme(throwingStorage);
    expect(readRes.source).toBe('default');
    expect(readRes.theme).toEqual(DEFAULT_THEME);
    expect(readRes.error).toContain('storage read denied');

    const saveRes = saveTheme({ paletteId: '01', tint: 'light' }, throwingStorage);
    expect(saveRes.ok).toBe(false);
    expect(saveRes.theme).toEqual({ paletteId: '01', tint: 'light' });
    expect(saveRes.error).toContain('quota exceeded');
  });

  it('raises opacity to satisfy contrast when backdrop is known and prefers high contrast', () => {
    // Unknown material or missing contrast evidence always falls back to solid
    const missingEvidence = resolveMaterial(
      { paletteId: '04', tint: 'light' },
      { backdropSupported: true, hasContrastEvidence: false, backgroundHex: '#101010' },
    );
    expect(missingEvidence.mode).toBe('solid');
    expect(missingEvidence.opacity).toBe(1);

    // Known dark backdrop with 01 light (0.38) should guarantee AA contrast (raising opacity if needed)
    const knownBackdrop = resolveMaterial(
      { paletteId: '01', tint: 'light' },
      { backdropSupported: true, hasContrastEvidence: true, backgroundHex: '#181818' },
    );
    expect(knownBackdrop.contrastRatio).toBeGreaterThanOrEqual(4.5);
    expect(knownBackdrop.opacity).toBeGreaterThanOrEqual(0.38);

    // High contrast / forced colors overrides tint and always uses solid high-contrast surface
    const hcLight = resolveMaterial(
      { paletteId: '04', tint: 'light' },
      {
        backdropSupported: true,
        hasContrastEvidence: true,
        backgroundHex: '#404040',
        highContrast: true,
      },
    );
    expect(hcLight.mode).toBe('high-contrast');
    expect(hcLight.opacity).toBe(1);
    expect(hcLight.contrastRatio).toBeGreaterThanOrEqual(7);

    const hcDark = resolveMaterial(
      { paletteId: '02', tint: 'standard' },
      { forcedColors: true },
    );
    expect(hcDark.mode).toBe('high-contrast');
    expect(hcDark.opacity).toBe(1);
    expect(hcDark.contrastRatio).toBeGreaterThanOrEqual(7);
  });

  it('rejects inherited prototype property names and ordinary unknown paletteIds safely', () => {
    const invalidIds = ['constructor', '__proto__', 'toString', '99', 'unknown'];

    for (const id of THEME_PALETTE_IDS) {
      expect(normalizeTheme({ paletteId: id, tint: 'light' })).toEqual({
        paletteId: id,
        tint: 'light',
      });
      expect(getThemePalette(id).id).toBe(id);
    }

    for (const badId of invalidIds) {
      expect(normalizeTheme({ paletteId: badId, tint: 'light' })).toEqual({
        paletteId: DEFAULT_THEME.paletteId,
        tint: 'light',
      });
      expect(getThemePalette(badId as ThemePaletteId).id).toBe(DEFAULT_THEME.paletteId);

      // v2 read path recovers only paletteId while preserving valid tint
      const v2Storage = createMemoryStorage({
        [THEME_STORAGE_KEY_V2]: JSON.stringify({ paletteId: badId, tint: 'light' }),
      });
      expect(readTheme(v2Storage)).toEqual({
        source: 'v2',
        theme: { paletteId: DEFAULT_THEME.paletteId, tint: 'light' },
        recoveredFields: ['paletteId'],
      });

      // Legacy v1 read path recovers only paletteId, preserves valid tint, and leaves v1 intact
      const v1Raw = JSON.stringify({ paletteId: badId, tint: 'light' });
      const v1Storage = createMemoryStorage({
        [THEME_STORAGE_KEY_V1]: v1Raw,
      });
      expect(readTheme(v1Storage)).toEqual({
        source: 'v1',
        theme: { paletteId: DEFAULT_THEME.paletteId, tint: 'light' },
        recoveredFields: ['paletteId'],
      });
      expect(v1Storage.getItem(THEME_STORAGE_KEY_V1)).toBe(v1Raw);

      // saveTheme normalizes invalid paletteId to default while preserving valid tint
      const saveStorage = createMemoryStorage();
      const saveRes = saveTheme({ paletteId: badId, tint: 'light' }, saveStorage);
      expect(saveRes).toEqual({
        ok: true,
        theme: { paletteId: DEFAULT_THEME.paletteId, tint: 'light' },
      });
      expect(saveStorage.getItem(THEME_STORAGE_KEY_V2)).toBe(
        JSON.stringify({ paletteId: DEFAULT_THEME.paletteId, tint: 'light' }),
      );
    }
  });

  it('uses provisional native tint with opaque local text backing for all 5 palettes x 2 tints without claiming physical glass proof', () => {
    for (const palette of THEME_PALETTES) {
      for (const tint of THEME_TINTS) {
        const expectedStrength = THEME_TINT_STRENGTH[tint];
        const provisional = resolveMaterial(
          { paletteId: palette.id, tint },
          {
            backdropSupported: true,
            hasContrastEvidence: false,
            nativeDwmAttempted: true,
          },
        );

        expect(provisional.mode).toBe('tinted');
        expect(provisional.reason).toBe('provisional-native-dwm-tint');
        expect(provisional.provisionalNativeMaterial).toBe(true);
        expect(provisional.physicalGlassProven).toBe(false);
        expect(provisional.contrastBasis).toBe('local-text-backing');
        expect(provisional.targetTintStrength).toBe(expectedStrength);
        expect(provisional.opacity).toBe(expectedStrength);
        expect(provisional.cssVars['--theme-raw-base']).toBe(palette.baseHex);
        expect(provisional.cssVars['--theme-app-bg']).toBe('transparent');
        expect(provisional.cssVars['--theme-surface']).toMatch(/^rgba\(\d+, \d+, \d+, /);
        expect(provisional.cssVars['--theme-text-backing']).toMatch(/^#[0-9A-F]{6}$/);
        expect(provisional.cssVars['--theme-backdrop-filter']).toBe('none');
        expect(
          contrastRatio(provisional.textHex, provisional.cssVars['--theme-text-backing']),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(provisional.mutedTextHex, provisional.cssVars['--theme-text-backing']),
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps solid fallback when native DWM status is absent or false and overrides tint in high-contrast/forced-colors', () => {
    for (const paletteId of THEME_PALETTE_IDS) {
      for (const tint of THEME_TINTS) {
        const fallback = resolveMaterial(
          { paletteId, tint },
          { backdropSupported: false, hasContrastEvidence: false, nativeDwmAttempted: false },
        );
        expect(fallback.mode).toBe('solid');
        expect(fallback.opacity).toBe(1);
        expect(fallback.provisionalNativeMaterial).toBe(false);
        expect(fallback.physicalGlassProven).toBe(false);
        expect(fallback.contrastBasis).toBe('solid-surface');
        expect(fallback.contrastRatio).toBeGreaterThanOrEqual(4.5);

        const hc = resolveMaterial(
          { paletteId, tint },
          {
            backdropSupported: true,
            hasContrastEvidence: false,
            nativeDwmAttempted: true,
            highContrast: true,
          },
        );
        expect(hc.mode).toBe('high-contrast');
        expect(hc.opacity).toBe(1);
        expect(hc.provisionalNativeMaterial).toBe(false);
        expect(hc.physicalGlassProven).toBe(false);
        expect(hc.contrastBasis).toBe('high-contrast');
        expect(hc.contrastRatio).toBeGreaterThanOrEqual(7);

        const forced = resolveMaterial(
          { paletteId, tint },
          {
            backdropSupported: true,
            hasContrastEvidence: false,
            nativeDwmAttempted: true,
            forcedColors: true,
          },
        );
        expect(forced.mode).toBe('high-contrast');
        expect(forced.opacity).toBe(1);
        expect(forced.provisionalNativeMaterial).toBe(false);
        expect(forced.physicalGlassProven).toBe(false);
        expect(forced.contrastBasis).toBe('high-contrast');
        expect(forced.contrastRatio).toBeGreaterThanOrEqual(7);
      }
    }
  });
});
