// Color palettes for the player UI. Each palette gives a few brand colors per mode; the full set
// of CSS variables (surface ladder, ink steps, hairlines, data colors) is derived from them.
// Data colors are one series per lane (waveform / spectrum / loudness each have their own lane and
// axis), so each is checked for ≥ 3:1 contrast against its surface (see test/palettes-test.js);
// every spectrogram colormap rises monotonically in lightness.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.VideoPlayerPalettes = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * bg: darkest brand color (dark-mode panels, video stage); swatch: shown in the picker.
   * dark / light: accent (selected buttons, playhead accents), onAccent (text on it), wave (waveform
   * RMS core + spectrum line), wavePeak (waveform peak envelope), loud (loudness + selection),
   * good / warn / danger (meter zones, clipping), ink (light mode text).
   * cmap: spectrogram colormap, dark → light.
   */
  const PALETTES = {
    tide: {
      name: 'Tide', bg: '#021f28', swatch: ['#021f28', '#01ffc3', '#00b5b5', '#ff4d78'],
      dark: { accent: '#00b5b5', onAccent: '#021f28', accentHi: '#01ffc3', wave: '#01ffc3', wavePeak: '#00b5b5', loud: '#ff4d78', good: '#01ffc3', warn: '#ffc24b', danger: '#ff4d78' },
      light: { accent: '#00b5b5', onAccent: '#021f28', accentHi: '#009e9e', wave: '#009e9e', wavePeak: 'rgba(0, 181, 181, 0.4)', loud: '#e8335f', good: '#00a07a', warn: '#e0a000', danger: '#e8335f', ink: '#021f28' },
      cmap: ['#010d12', '#021f28', '#04404c', '#006c72', '#00b5b5', '#01ffc3', '#c9fff0'],
    },
    twilight: {
      name: 'Twilight', bg: '#0b1b32', swatch: ['#0d1e4c', '#c48cb3', '#e5c9d7', '#83a6ce', '#26415e', '#0b1b32'],
      dark: { accent: '#c48cb3', onAccent: '#0b1b32', accentHi: '#e5c9d7', wave: '#83a6ce', wavePeak: '#3f6189', loud: '#d79cc4', good: '#83a6ce', warn: '#e5c9d7', danger: '#ec6f95' },
      light: { accent: '#0d1e4c', onAccent: '#ffffff', accentHi: '#26415e', wave: '#3e6a9e', wavePeak: 'rgba(131, 166, 206, 0.5)', loud: '#a05090', good: '#3e6a9e', warn: '#b07a00', danger: '#c43a5c', ink: '#0b1b32' },
      cmap: ['#050d1a', '#0d1e4c', '#26415e', '#8a6aa0', '#c48cb3', '#e5c9d7', '#fdf7fa'],
    },
    ember: {
      name: 'Ember', bg: '#181a2f', swatch: ['#181a2f', '#242e49', '#37415c', '#fda481', '#b4182d', '#54162b'],
      dark: { accent: '#fda481', onAccent: '#181a2f', accentHi: '#ffc3a8', wave: '#fda481', wavePeak: '#9a5a4e', loud: '#ec4a5e', good: '#fda481', warn: '#ffd2a8', danger: '#ec4a5e' },
      light: { accent: '#b4182d', onAccent: '#ffffff', accentHi: '#8f1123', wave: '#c85a32', wavePeak: 'rgba(253, 164, 129, 0.5)', loud: '#b4182d', good: '#c85a32', warn: '#c98a00', danger: '#b4182d', ink: '#181a2f' },
      cmap: ['#0d0e1a', '#181a2f', '#54162b', '#b4182d', '#e8664f', '#fda481', '#fff1ea'],
    },
    supernova: {
      name: 'Supernova', bg: '#111111', swatch: ['#111111', '#ffc700', '#ffde69', '#ffffff'],
      dark: { accent: '#ffc700', onAccent: '#111111', accentHi: '#ffde69', wave: '#ffde69', wavePeak: '#a88300', loud: '#f2f2f2', good: '#ffde69', warn: '#ffc700', danger: '#ff6b4a' },
      light: { accent: '#111111', onAccent: '#ffc700', accentHi: '#333333', wave: '#9c7800', wavePeak: 'rgba(255, 199, 0, 0.55)', loud: '#111111', good: '#9c7800', warn: '#d9a400', danger: '#d9441f', ink: '#111111' },
      cmap: ['#000000', '#1c1700', '#4d3d00', '#a88300', '#ffc700', '#ffde69', '#ffffff'],
    },
    matrix: {
      name: 'Deep Matrix', bg: '#0b1a12', swatch: ['#0b1a12', '#b4ff00'],
      dark: { accent: '#b4ff00', onAccent: '#0b1a12', accentHi: '#d4ff6b', wave: '#b4ff00', wavePeak: '#4f7a0a', loud: '#e6f2dc', good: '#b4ff00', warn: '#f2e43a', danger: '#ff5a3c' },
      light: { accent: '#0b1a12', onAccent: '#b4ff00', accentHi: '#1f3a28', wave: '#4a8500', wavePeak: 'rgba(140, 214, 0, 0.45)', loud: '#0b1a12', good: '#4a8500', warn: '#a88c00', danger: '#d0391b', ink: '#0b1a12' },
      cmap: ['#030806', '#0b1a12', '#16391c', '#2f6a12', '#6cb000', '#b4ff00', '#efffc7'],
    },
    synthwave: {
      name: 'Synthwave', bg: '#1d0630', swatch: ['#3b0855', '#852467', '#fd9083', '#ee3270', '#498095', '#30c0b7'],
      dark: { accent: '#30c0b7', onAccent: '#1d0630', accentHi: '#7fe6df', wave: '#30c0b7', wavePeak: '#498095', loud: '#ee3270', good: '#30c0b7', warn: '#fd9083', danger: '#ee3270' },
      light: { accent: '#3b0855', onAccent: '#ffffff', accentHi: '#852467', wave: '#1e9a93', wavePeak: 'rgba(48, 192, 183, 0.38)', loud: '#d81e5b', good: '#1e9a93', warn: '#d9703f', danger: '#d81e5b', ink: '#1d0630' },
      cmap: ['#0e0218', '#3b0855', '#852467', '#ee3270', '#fd9083', '#ffd9cf'],
    },
  };

  function rgb(hex) { const h = hex.replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); }
  function hex(c) { return '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join(''); }
  /** a → b by t (0…1). */
  function mix(a, b, t) { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * t)); }
  function rgba(c, a) { const [r, g, b] = rgb(c); return `rgba(${r}, ${g}, ${b}, ${a})`; }

  /** CSS variables for a palette in a mode. @param {string} id @param {'dark' | 'light'} mode */
  function vars(id, mode) {
    const p = PALETTES[id] || PALETTES.tide, c = p[mode], bg = p.bg;
    const v = {};
    if (mode === 'dark') {
      const ink = mix('#ffffff', c.accentHi, 0.06);
      Object.assign(v, {
        '--canvas': mix(bg, '#000000', 0.3), '--surface-1': bg, '--surface-2': mix(bg, '#ffffff', 0.035),
        '--surface-3': mix(bg, '#ffffff', 0.07), '--surface-4': mix(bg, '#ffffff', 0.1),
        '--hairline': mix(bg, '#ffffff', 0.09), '--hairline-strong': mix(bg, '#ffffff', 0.17), '--hairline-tertiary': mix(bg, '#ffffff', 0.25),
        '--ink': ink, '--ink-muted': mix(ink, bg, 0.2), '--ink-subtle': mix(ink, bg, 0.45), '--ink-tertiary': mix(ink, bg, 0.62),
        '--overlay-bg': rgba(bg, 0.94), '--scrim': rgba(mix(bg, '#000000', 0.3), 0.78),
        '--cv-grid': rgba(ink, 0.08), '--cv-grid-soft': rgba(ink, 0.04), '--cv-hover': rgba(ink, 0.35),
        '--cv-dim': rgba(mix(bg, '#000000', 0.3), 0.6), '--cv-label-bg': rgba(bg, 0.82), '--cv-int': rgba(ink, 0.65),
        '--cv-sel': rgba(c.loud, 0.13), '--cv-mom': rgba(c.loud, 0.4),
        '--primary-soft': rgba(c.accent, 0.18), '--primary-ring': rgba(c.accentHi, 0.5),
      });
    } else {
      const ink = c.ink;
      Object.assign(v, {
        '--canvas': mix('#ffffff', bg, 0.05), '--surface-1': '#ffffff', '--surface-2': mix('#ffffff', bg, 0.025),
        '--surface-3': mix('#ffffff', bg, 0.06), '--surface-4': mix('#ffffff', bg, 0.1),
        '--hairline': mix('#ffffff', bg, 0.11), '--hairline-strong': mix('#ffffff', bg, 0.2), '--hairline-tertiary': mix('#ffffff', bg, 0.3),
        '--ink': ink, '--ink-muted': mix(ink, '#ffffff', 0.18), '--ink-subtle': mix(ink, '#ffffff', 0.4), '--ink-tertiary': mix(ink, '#ffffff', 0.58),
        '--overlay-bg': 'rgba(255, 255, 255, 0.96)', '--scrim': rgba(mix('#ffffff', bg, 0.05), 0.82),
        '--cv-grid': rgba(ink, 0.08), '--cv-grid-soft': rgba(ink, 0.04), '--cv-hover': rgba(ink, 0.3),
        '--cv-dim': rgba(mix('#ffffff', bg, 0.05), 0.7), '--cv-label-bg': 'rgba(255, 255, 255, 0.86)', '--cv-int': rgba(ink, 0.6),
        '--cv-sel': rgba(c.loud, 0.09), '--cv-mom': rgba(c.loud, 0.38),
        '--primary-soft': rgba(c.accent, 0.12), '--primary-ring': rgba(c.accent, 0.4),
      });
    }
    Object.assign(v, {
      '--primary': c.accent, '--primary-hover': c.accentHi, '--on-primary': c.onAccent,
      '--success': c.good, '--warn': c.warn, '--danger': c.danger,
      '--cv-peak': c.wavePeak, '--cv-rms': c.wave, '--cv-spec': c.wave, '--cv-loud': c.loud, '--cv-sel-edge': c.loud,
      // video stage and the overlays on it stay dark in both modes
      '--stage': bg, '--play-bg': PALETTES[id].dark.accentHi, '--play-ink': bg,
      '--badge-bg': rgba(bg, 0.82), '--badge-line': mix(bg, '#ffffff', 0.2), '--badge-ink': mix('#ffffff', bg, 0.2),
      '--badge-accent': PALETTES[id].dark.accentHi,
    });
    return v;
  }

  return { PALETTES, vars, mix };
});
