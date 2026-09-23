import { describe, expect, it, vi } from 'vitest';
import { identityFrame } from './types';
import { defaultExportSettings, EXPORT_SETTINGS_KEY, exportDimensions, exportNames, loadExportSettings, saveExportSettings, validExportSettings } from './export-settings';

it.each([
  { format: ['jpeg'] }, { format: 'webp' }, { quality: true }, { quality: Infinity }, { quality: .5 }, { quality: 101 },
  { profile: 'display-p3' }, { metadata: 'preserve' }, { naming: 'path' },
  { resize: { mode: 'original', width: 2 } }, { resize: { mode: 'long_edge', long_edge: '2048' } },
  { resize: { mode: 'fit_box', width: 32769, height: 1 } }, { resize: { mode: 'fit_box', width: 1, height: -1 } },
  { resize: { mode: 'fit_box', width: 1 } }, { resize: null }, { destination: '/home/photos' },
])('rejects noncanonical remembered settings: %j', patch => {
  expect(validExportSettings({ ...defaultExportSettings(), ...patch })).toBe(false);
});

it('survives disabled browser storage without persisting anything else', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('quota'); } });
  expect(loadExportSettings()).toEqual(defaultExportSettings());
  expect(saveExportSettings(defaultExportSettings())).toBe(false);
});

it('round-trips only versioned validated output settings without selection or edit drafts', () => {
  localStorage.clear();
  const initial = { format: 'jpeg', quality: 95, resize: { mode: 'original' }, profile: 'srgb', metadata: 'strip', naming: 'source-edited' };
  expect(defaultExportSettings()).toEqual(initial);
  expect(loadExportSettings()).toEqual(initial);
  const settings = { ...defaultExportSettings(), resize: { mode: 'long_edge' as const, long_edge: 2048 } };
  expect(saveExportSettings(settings)).toBe(true);
  expect(JSON.parse(localStorage.getItem(EXPORT_SETTINGS_KEY)!)).toEqual({ version: 1, settings });
  expect(loadExportSettings()).toEqual(settings);
  const loaded = loadExportSettings(); loaded.quality = 2;
  expect(loadExportSettings().quality).toBe(95);
  for (const raw of ['{', 'null', JSON.stringify({ version: 2, settings }), JSON.stringify({ version: 1, settings: { ...settings, quality: '95' } }), JSON.stringify({ version: 1, settings: { ...settings, image_ids: ['a'] } }), JSON.stringify({ version: 1, settings, drafts: [] }), JSON.stringify({ version: 1, settings: { ...settings, resize: { mode: 'long_edge', long_edge: 0 } } })]) {
    localStorage.setItem(EXPORT_SETTINGS_KEY, raw);
    expect(loadExportSettings()).toEqual(initial);
  }
  expect(saveExportSettings({ ...settings, quality: NaN })).toBe(false);
});

it('predicts safe ASCII backend names and case-insensitive collisions in captured order', () => {
  expect(exportNames(['IMG.CR2', 'img.png', 'img.CR2', 'bad /\\:é🔥.CR2', '....CR2', 'a.b.CR2'], 'jpeg')).toEqual([
    'IMG-edited.jpg', 'img-edited-2.jpg', 'img-edited-3.jpg', 'bad______-edited.jpg', 'photo-edited.jpg', 'a.b-edited.jpg',
  ]);
  const names = exportNames(['x'.repeat(180) + '.CR2', 'X'.repeat(121) + '.cr2'], 'png');
  expect(names).toEqual(['x'.repeat(120) + '-edited.png', 'X'.repeat(120) + '-edited-2.png']);
  expect(new Set(names.map(name => name.toLowerCase())).size).toBe(2);
  expect(names.every(name => name.length <= 150 && /^[A-Za-z0-9._-]+$/.test(name))).toBe(true);
});

describe('exportDimensions', () => {
  it.each([0, 90, 180, 270] as const)('keeps %s° orientation and flips in the canonical geometry before resizing', rotation => {
    const frame = { ...identityFrame(), rotation, flip_horizontal: true, flip_vertical: true };
    expect(exportDimensions(6000, 4000, frame, { mode: 'long_edge', long_edge: 2048 })).toEqual(rotation % 180 ? { width: 1365, height: 2048 } : { width: 2048, height: 1365 });
  });
  it('keeps safe straightening and fractional crop epsilon edges before final half-up resize', () => {
    expect(exportDimensions(720, 480, { ...identityFrame(), straighten: 30 }, { mode: 'original' })).toEqual({ width: 445, height: 297 });
    expect(exportDimensions(7, 11, { ...identityFrame(), crop: { x: .1, y: .2, width: .3, height: .4 } }, { mode: 'long_edge', long_edge: 2 })).toEqual({ width: 1, height: 2 });
    expect(exportDimensions(100, 80, { ...identityFrame(), crop: { x: .1, y: .1, width: .2, height: .2 } }, { mode: 'original' })).toEqual({ width: 20, height: 16 });
  });
  it('rejects invalid or oversized source dimensions instead of silently shrinking the budget', () => {
    for (const [width, height] of [[0, 2], [2.5, 2], [NaN, 2], [32769, 1], [10000, 10000]]) {
      expect(() => exportDimensions(width, height, undefined, { mode: 'long_edge', long_edge: 1 })).toThrow(/dimensions/i);
    }
    expect(() => exportDimensions(3, 2, undefined, { mode: 'long_edge', long_edge: 0 })).toThrow(/resize/i);
  });
  it('uses full-resolution canonical framing before half-up shrink-only sizing', () => {
    const frame = { ...identityFrame(), rotation: 90 as const, crop: { x: .1, y: .2, width: .5, height: .5 } };
    expect(exportDimensions(100, 60, frame, { mode: 'original' })).toEqual({ width: 30, height: 50 });
    expect(exportDimensions(100, 60, frame, { mode: 'long_edge', long_edge: 25 })).toEqual({ width: 15, height: 25 });
    expect(exportDimensions(3, 2, identityFrame(), { mode: 'fit_box', width: 2, height: 1 })).toEqual({ width: 2, height: 1 });
    expect(exportDimensions(1, 32768, identityFrame(), { mode: 'long_edge', long_edge: 1 })).toEqual({ width: 1, height: 1 });
    expect(exportDimensions(3, 2, identityFrame(), { mode: 'long_edge', long_edge: 2048 })).toEqual({ width: 3, height: 2 });
  });
});
