import { gsap } from '../../vendor/gsap/index.js';

const MOSAIC_CELL = 16;
const MOSAIC_GLYPHS = '0123456789ABCDEF[]<>*+';

function createRng(seedInit) {
  let seed = seedInit >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export function createExitEffects(overlayEl) {
  if (!overlayEl) {
    return {
      run: ({ onCovered } = {}) => {
        if (typeof onCovered === 'function') onCovered();
        return Promise.resolve();
      },
      reset: () => {}
    };
  }

  const bladeTop = overlayEl.querySelector('.shutter-blade-top');
  const bladeBottom = overlayEl.querySelector('.shutter-blade-bottom');
  const laser = overlayEl.querySelector('.shutter-seam-laser');
  const canvas = overlayEl.querySelector('#v3-mosaic-canvas');
  const veil = overlayEl.querySelector('.v3-fade-veil');
  const ctx = canvas ? canvas.getContext('2d') : null;

  let activeTween = null;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let cols = 0;
  let rows = 0;
  let jitterIn = new Float32Array(0);
  let jitterOut = new Float32Array(0);
  let accentFlags = new Uint8Array(0);
  let glyphIdx = new Uint8Array(0);

  const resetVisuals = () => {
    gsap.set(overlayEl, { autoAlpha: 0 });
    if (bladeTop) gsap.set(bladeTop, { yPercent: -100, autoAlpha: 1 });
    if (bladeBottom) gsap.set(bladeBottom, { yPercent: 100, autoAlpha: 1 });
    if (laser) gsap.set(laser, { scaleX: 0, autoAlpha: 0, transformOrigin: '50% 50%' });
    if (veil) gsap.set(veil, { autoAlpha: 0 });
    if (canvas) {
      gsap.set(canvas, { autoAlpha: 0 });
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
  };

  resetVisuals();

  const ensureMosaicGrid = () => {
    if (!canvas || !ctx) return;
    const vw = window.innerWidth || 1920;
    const vh = window.innerHeight || 1080;
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);

    const needResize = vw !== width || vh !== height || nextDpr !== dpr || !cols;
    width = vw;
    height = vh;
    dpr = nextDpr;

    if (needResize) {
      canvas.width = Math.round(vw * dpr);
      canvas.height = Math.round(vh * dpr);
      cols = Math.ceil(vw / MOSAIC_CELL);
      rows = Math.ceil(vh / MOSAIC_CELL);
      const total = cols * rows;
      jitterIn = new Float32Array(total);
      jitterOut = new Float32Array(total);
      accentFlags = new Uint8Array(total);
      glyphIdx = new Uint8Array(total);

      const rand = createRng(20261216);
      for (let i = 0; i < total; i += 1) {
        jitterIn[i] = (rand() * 2 - 1) * 0.12;
        jitterOut[i] = (rand() * 2 - 1) * 0.14;
        accentFlags[i] = rand() < 0.10 ? 1 : 0;
        glyphIdx[i] = Math.floor(rand() * MOSAIC_GLYPHS.length);
      }
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const getMosaicPalette = () => {
    const isLight = typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'light';
    const styles = (typeof window !== 'undefined' && typeof getComputedStyle === 'function')
      ? getComputedStyle(document.documentElement)
      : null;
    const blockVar = styles?.getPropertyValue('--dissolve-block')?.trim();
    const glyphVar = styles?.getPropertyValue('--dissolve-glyph')?.trim();
    const accentVar = styles?.getPropertyValue('--accent-primary')?.trim();
    return {
      block: blockVar || (isLight ? '#F1F2F4' : '#141316'),
      accent: accentVar || '#E95420',
      leadGlyph: isLight ? (glyphVar || 'rgba(20, 19, 22, 0.48)') : 'rgba(242, 243, 245, 0.34)',
      trailGlyph: isLight ? (glyphVar || 'rgba(20, 19, 22, 0.56)') : 'rgba(242, 243, 245, 0.42)',
      bgGlyphA: isLight ? 'rgba(20, 19, 22, 0.14)' : 'rgba(242, 243, 245, 0.10)',
      bgGlyphB: isLight ? 'rgba(20, 19, 22, 0.16)' : 'rgba(242, 243, 245, 0.11)'
    };
  };

  let mosaicPalette = getMosaicPalette();

  // Two-phase L->R pixel-character noise wave dissolve (Ref Video 0 T6, 700ms default)
  const drawMosaicFrame = (elapsedMs, totalMs, coverMs) => {
    if (!ctx || !canvas) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ctx.font = '600 10px "JetBrains Mono", "Fira Code", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const invCols = cols > 1 ? 1 / (cols - 1) : 1;
    const isPhaseA = elapsedMs <= coverMs;
    const pA = Math.min(1, elapsedMs / Math.max(1, coverMs));
    const pB = Math.max(0, Math.min(1, (elapsedMs - coverMs) / Math.max(1, totalMs - coverMs)));

    // Overscan fronts slightly so 100% covers/clears cleanly past jitter bounds
    const frontA = -0.14 + pA * 1.28;
    const frontB = -0.16 + pB * 1.32;
    const mutateBucket = Math.floor(elapsedMs / 55);

    for (let r = 0; r < rows; r += 1) {
      const py = r * MOSAIC_CELL;
      const rowOffset = r * cols;
      for (let c = 0; c < cols; c += 1) {
        const idx = rowOffset + c;
        const xNorm = c * invCols;

        if (isPhaseA) {
          const distIn = frontA - (xNorm + jitterIn[idx]);
          if (distIn < 0) continue;

          ctx.fillStyle = mosaicPalette.block;
          ctx.fillRect(c * MOSAIC_CELL, py, MOSAIC_CELL + 0.5, MOSAIC_CELL + 0.5);

          // Stamp dim monospace hex/ASCII chars, leading edge accented (~10%)
          if (distIn < 0.24) {
            const gChar = MOSAIC_GLYPHS[(glyphIdx[idx] + mutateBucket) % MOSAIC_GLYPHS.length];
            ctx.fillStyle = accentFlags[idx] ? mosaicPalette.accent : mosaicPalette.leadGlyph;
            ctx.fillText(gChar, c * MOSAIC_CELL + MOSAIC_CELL * 0.5, py + MOSAIC_CELL * 0.55);
          } else if ((idx + r) % 7 === 0) {
            const gChar = MOSAIC_GLYPHS[glyphIdx[idx]];
            ctx.fillStyle = mosaicPalette.bgGlyphA;
            ctx.fillText(gChar, c * MOSAIC_CELL + MOSAIC_CELL * 0.5, py + MOSAIC_CELL * 0.55);
          }
        } else {
          const eraseMetric = frontB - (xNorm + jitterOut[idx]);
          if (eraseMetric >= 0) continue;

          ctx.fillStyle = mosaicPalette.block;
          ctx.fillRect(c * MOSAIC_CELL, py, MOSAIC_CELL + 0.5, MOSAIC_CELL + 0.5);

          // Crisp trailing noise edge with rare orange spark chars
          if (eraseMetric > -0.14) {
            const gChar = MOSAIC_GLYPHS[(glyphIdx[idx] + mutateBucket) % MOSAIC_GLYPHS.length];
            ctx.fillStyle = accentFlags[idx] ? mosaicPalette.accent : mosaicPalette.trailGlyph;
            ctx.fillText(gChar, c * MOSAIC_CELL + MOSAIC_CELL * 0.5, py + MOSAIC_CELL * 0.55);
          } else if ((idx + r) % 9 === 0) {
            const gChar = MOSAIC_GLYPHS[glyphIdx[idx]];
            ctx.fillStyle = mosaicPalette.bgGlyphB;
            ctx.fillText(gChar, c * MOSAIC_CELL + MOSAIC_CELL * 0.5, py + MOSAIC_CELL * 0.55);
          }
        }
      }
    }
  };

  return {
    run({ mode = 'mosaic', durationMs = 700, reducedMotion = false, audio = null, onCovered = null } = {}) {
      return new Promise((resolve) => {
        this.reset();
        gsap.set(overlayEl, { autoAlpha: 1 });

        let coveredCalled = false;
        const fireCovered = () => {
          if (coveredCalled) return;
          coveredCalled = true;
          if (typeof onCovered === 'function') onCovered();
        };

        const effectiveMode = reducedMotion ? 'fade' : (mode || 'mosaic');

        if (effectiveMode === 'fade') {
          const totalSec = Math.max(0.28, (durationMs || 350) / 1000);
          const half = totalSec * 0.5;
          if (!veil) {
            fireCovered();
            resetVisuals();
            resolve();
            return;
          }
          const tl = gsap.timeline({
            onComplete: () => {
              resetVisuals();
              resolve();
            }
          });
          activeTween = tl;
          tl.to(veil, { autoAlpha: 1, duration: half, ease: 'power2.inOut' }, 0)
            .add(fireCovered, half)
            .to(veil, { autoAlpha: 0, duration: half, ease: 'power2.out' }, half);
          return;
        }

        if (effectiveMode === 'shutter') {
          const closeDur = 0.38;
          const impactAt = 0.36;
          const openDur = 0.34;
          const tl = gsap.timeline({
            onComplete: () => {
              resetVisuals();
              resolve();
            }
          });
          activeTween = tl;
          const blades = [bladeTop, bladeBottom].filter(Boolean);
          if (blades.length > 0) {
            tl.to(blades, { yPercent: 0, duration: closeDur, ease: 'rhineCut' }, 0);
          }
          tl.add(() => {
            if (audio && typeof audio.playSlashImpact === 'function') {
              audio.playSlashImpact();
            }
            fireCovered();
          }, impactAt);
          if (laser) {
            tl.fromTo(
              laser,
              { scaleX: 0, autoAlpha: 1 },
              { scaleX: 1, autoAlpha: 1, duration: 0.11, ease: 'power4.out' },
              impactAt
            ).to(
              laser,
              { scaleX: 0, autoAlpha: 0, duration: 0.18, ease: 'power2.in' },
              impactAt + 0.12
            );
          }
          if (bladeTop) {
            tl.to(bladeTop, { yPercent: -100, duration: openDur, ease: 'rhineSnap' }, impactAt + 0.14);
          }
          if (bladeBottom) {
            tl.to(bladeBottom, { yPercent: 100, duration: openDur, ease: 'rhineSnap' }, impactAt + 0.14);
          }
          return;
        }

        // Default: 'mosaic' — two-phase L->R pixel-character noise wave dissolve (700ms)
        const totalMs = Math.max(400, Number(durationMs) || 700);
        const coverMs = Math.min(200, Math.max(120, Math.round(totalMs * (180 / 700))));
        if (!canvas || !ctx) {
          fireCovered();
          resetVisuals();
          resolve();
          return;
        }

        mosaicPalette = getMosaicPalette();
        ensureMosaicGrid();
        gsap.set(canvas, { autoAlpha: 1 });
        if (audio && typeof audio.playDissolveSweep === 'function') {
          audio.playDissolveSweep(totalMs);
        }

        const proxy = { ms: 0 };
        activeTween = gsap.to(proxy, {
          ms: totalMs,
          duration: totalMs / 1000,
          ease: 'none',
          onUpdate: () => {
            drawMosaicFrame(proxy.ms, totalMs, coverMs);
            if (proxy.ms >= coverMs) {
              fireCovered();
            }
          },
          onComplete: () => {
            fireCovered();
            resetVisuals();
            resolve();
          }
        });
      });
    },

    reset() {
      if (activeTween) {
        activeTween.kill();
        activeTween = null;
      }
      resetVisuals();
    }
  };
}
