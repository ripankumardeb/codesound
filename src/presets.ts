export interface SoundPreset {
  id: string;
  label: string;
  description: string;
  settings: {
    fileTypeMap: Record<string, string>;
    clickTier: 'click_soft' | 'click_normal' | 'click_sharp';
    masterVolume: number;
    typingVolume: number;
    ambientVolume: number;
  };
  previewAmbientId: string;
}

/**
 * Each preset bundles several settings into one click so the user doesn't
 * have to hand-tune fileTypeMap / volumes / click style separately. Applying
 * one just updates the normal codesound.* settings -- nothing magic, just a
 * convenient bundle.
 */
export const SOUND_PRESETS: SoundPreset[] = [
  {
    id: 'cyberpunk_night',
    label: '🌃 Cyberpunk Night',
    description: 'Driving synth-wave everywhere, sharp clicks, louder and energetic.',
    settings: {
      fileTypeMap: {
        default: 'synthwave_intense',
        json: 'synthwave_intense',
        yaml: 'synthwave_intense',
        toml: 'synthwave_intense',
        dotenv: 'synthwave_intense',
        jsonc: 'synthwave_intense',
        markdown: 'rain_calm',
        plaintext: 'rain_calm',
        javascript: 'synthwave_intense',
        typescript: 'synthwave_intense',
        python: 'synthwave_intense',
        test: 'synthwave_intense',
      },
      clickTier: 'click_sharp',
      masterVolume: 0.7,
      typingVolume: 0.6,
      ambientVolume: 0.5,
    },
    previewAmbientId: 'synthwave_intense',
  },
  {
    id: 'cozy_cafe',
    label: '☕ Cozy Cafe',
    description: 'Warm coffee-shop murmur, soft gentle clicks, lower volume.',
    settings: {
      fileTypeMap: {
        default: 'coffee_shop_energetic',
        json: 'coffee_shop_energetic',
        yaml: 'coffee_shop_energetic',
        toml: 'coffee_shop_energetic',
        dotenv: 'coffee_shop_energetic',
        jsonc: 'coffee_shop_energetic',
        markdown: 'rain_calm',
        plaintext: 'rain_calm',
        javascript: 'coffee_shop_energetic',
        typescript: 'coffee_shop_energetic',
        python: 'coffee_shop_energetic',
        test: 'coffee_shop_energetic',
      },
      clickTier: 'click_soft',
      masterVolume: 0.5,
      typingVolume: 0.4,
      ambientVolume: 0.4,
    },
    previewAmbientId: 'coffee_shop_energetic',
  },
  {
    id: 'deep_focus_lofi',
    label: '🎧 Deep Focus Lo-fi',
    description: 'Lo-fi beats for code, calm rain for docs, balanced and unobtrusive.',
    settings: {
      fileTypeMap: {
        default: 'lofi_beats',
        json: 'lofi_beats',
        yaml: 'lofi_beats',
        toml: 'lofi_beats',
        dotenv: 'lofi_beats',
        jsonc: 'lofi_beats',
        markdown: 'rain_calm',
        plaintext: 'rain_calm',
        javascript: 'lofi_beats',
        typescript: 'lofi_beats',
        python: 'lofi_beats',
        test: 'lofi_beats',
      },
      clickTier: 'click_normal',
      masterVolume: 0.55,
      typingVolume: 0.45,
      ambientVolume: 0.35,
    },
    previewAmbientId: 'lofi_beats',
  },
  {
    id: 'rainy_library',
    label: '🌧️ Rainy Library',
    description: 'Calm rain for everything, very soft clicks, quiet and studious.',
    settings: {
      fileTypeMap: {
        default: 'rain_calm',
        json: 'rain_calm',
        yaml: 'rain_calm',
        toml: 'rain_calm',
        dotenv: 'rain_calm',
        jsonc: 'rain_calm',
        markdown: 'rain_calm',
        plaintext: 'rain_calm',
        javascript: 'rain_calm',
        typescript: 'rain_calm',
        python: 'rain_calm',
        test: 'rain_calm',
      },
      clickTier: 'click_soft',
      masterVolume: 0.45,
      typingVolume: 0.3,
      ambientVolume: 0.4,
    },
    previewAmbientId: 'rain_calm',
  },
];
