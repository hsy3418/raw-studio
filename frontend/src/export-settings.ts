import { frameDimensions } from './frame';
import type { Frame } from './types';
import type { ExportSettings } from './export-types';

export const EXPORT_SETTINGS_KEY = 'raw-studio.export-settings.v1';
export const defaultExportSettings = (): ExportSettings => ({ format: 'jpeg', quality: 95, resize: { mode: 'original' }, profile: 'srgb', metadata: 'strip', naming: 'source-edited' });
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, names: string[]) => Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const integer = (value: unknown, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;

export function validExportSettings(value: unknown): value is ExportSettings {
  if (!object(value) || !keys(value, ['format', 'quality', 'resize', 'profile', 'metadata', 'naming'])) return false;
  if ((value.format !== 'jpeg' && value.format !== 'png') || !integer(value.quality, 100) || value.profile !== 'srgb' || value.metadata !== 'strip' || value.naming !== 'source-edited' || !object(value.resize)) return false;
  const resize = value.resize;
  return resize.mode === 'original' ? keys(resize, ['mode'])
    : resize.mode === 'long_edge' ? keys(resize, ['mode', 'long_edge']) && integer(resize.long_edge, 32768)
    : resize.mode === 'fit_box' && keys(resize, ['mode', 'width', 'height']) && integer(resize.width, 32768) && integer(resize.height, 32768);
}

export function loadExportSettings(): ExportSettings {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(EXPORT_SETTINGS_KEY) ?? 'null');
    if (object(raw) && keys(raw, ['version', 'settings']) && raw.version === 1 && validExportSettings(raw.settings)) return raw.settings;
  } catch { /* Disabled storage and corrupt data use safe defaults. */ }
  return defaultExportSettings();
}

export function saveExportSettings(settings: ExportSettings): boolean {
  if (!validExportSettings(settings)) return false;
  try { localStorage.setItem(EXPORT_SETTINGS_KEY, JSON.stringify({ version: 1, settings })); return true; }
  catch { return false; }
}

/** Predicts backend attachment names only, never a filesystem destination. */
export function exportNames(filenames: readonly string[], format: ExportSettings['format']): string[] {
  const used = new Set<string>();
  return filenames.map(filename => {
    const dot = filename.lastIndexOf('.');
    const source = dot < 0 ? filename : filename.slice(0, dot);
    // Unicode mode replaces a code point once, matching Python re.sub.
    const stem = source.replace(/[^A-Za-z0-9._-]/gu, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120) || 'photo';
    const extension = format === 'jpeg' ? 'jpg' : 'png';
    let name = `${stem}-edited.${extension}`;
    let suffix = 2;
    while (used.has(name.toLowerCase())) name = `${stem}-edited-${suffix++}.${extension}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** Catalog dimensions already include decode orientation; do not apply EXIF again. */
export function exportDimensions(width: number, height: number, frame: Frame | undefined, resize: ExportSettings['resize']) {
  if (!integer(width, 32768) || !integer(height, 32768) || width * height > 50_000_000) throw new Error('Source dimensions exceed export limits.');
  if (!validExportSettings({ ...defaultExportSettings(), resize })) throw new Error('Invalid export resize.');
  const framed = frameDimensions(width, height, frame);
  const scale = resize.mode === 'original' ? 1 : resize.mode === 'long_edge'
    ? Math.min(1, resize.long_edge / Math.max(framed.width, framed.height))
    : Math.min(1, resize.width / framed.width, resize.height / framed.height);
  return { width: Math.max(1, Math.floor(framed.width * scale + .5)), height: Math.max(1, Math.floor(framed.height * scale + .5)) };
}
