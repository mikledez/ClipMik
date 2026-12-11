import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors';
import { CLIP_PRESETS, VERTICAL_9X16_FILTER, getPreset } from './presets';

describe('presets', () => {
  it('defines vertical 9:16 with a cover-crop filter', () => {
    const preset = getPreset('vertical-9x16');
    expect(preset.width).toBe(1080);
    expect(preset.height).toBe(1920);
    expect(preset.filter).toBe(
      'scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1',
    );
    expect(preset.filter).toBe(VERTICAL_9X16_FILTER);
    expect(preset.filter).toContain('force_original_aspect_ratio=increase');
    expect(preset.filter).toContain('crop=1080:1920');
    expect(preset.filter).not.toContain('pad=');
  });

  it('exposes the preset registry', () => {
    expect(Object.keys(CLIP_PRESETS)).toEqual(['vertical-9x16']);
  });

  it('throws for unknown presets', () => {
    expect(() => getPreset('square-1x1')).toThrow(ValidationError);
  });
});
