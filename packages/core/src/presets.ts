import { PRESET_IDS, type ClipPreset, type PresetId } from './contracts';
import { ValidationError } from './errors';

export interface ClipPresetDefinition extends ClipPreset {
  /** FFmpeg `-vf` filter chain: cover-crop to the target frame, never stretch. */
  filter: string;
}

/**
 * Vertical 9:16 output. The source is scaled up/down preserving aspect ratio
 * until it covers the frame, then center-cropped. `setsar=1` keeps players
 * from treating the output as anamorphic.
 */
export const VERTICAL_9X16_FILTER =
  'scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1';

export const CLIP_PRESETS: Record<PresetId, ClipPresetDefinition> = {
  'vertical-9x16': {
    id: 'vertical-9x16',
    width: 1080,
    height: 1920,
    label: 'Vertical 9:16',
    filter: VERTICAL_9X16_FILTER,
  },
};

export function isPresetId(value: string): value is PresetId {
  return (PRESET_IDS as readonly string[]).includes(value);
}

export function getPreset(id: string): ClipPresetDefinition {
  if (!isPresetId(id)) {
    throw new ValidationError(`Unknown clip preset: "${id}"`);
  }
  return CLIP_PRESETS[id];
}
