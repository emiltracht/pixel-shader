import { getBehaviour, param } from "./behaviours";
import type { CompiledZone } from "./compile";
import { compileEmitter, cutouts, renderEmitter, ringAround, type EmitterArt } from "./emitter";
import type { PixelImage, Zone } from "./types";
import { TAU, blend, clamp, cycles, hash, hexToPacked, rng } from "./util";
import { amountGate, plug, type Place } from "./sockets";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

export interface Particles {
  count: number;
  sx: Float32Array;
  sy: Float32Array;
  /** Random phases and integer frequency multipliers. */
  ph1: Float32Array;
  ph2: Float32Array;
  ph3: Float32Array;
  fa: Uint8Array;
  fb: Uint8Array;
  fk: Uint8Array;
  /** Emitter style: the art's colours and where particles come out (emitter.ts). */
  art: EmitterArt;
}

/** Where each particle lives and its random phases, scattered over the painted area. */
export function compileParticles(img: PixelImage, zone: Zone, mask: Int32Array): Particles {
  const count = Math.round(param(zone.params, getBehaviour("particles"), "count"));
  const { w } = img;
  const pr = rng(zone.seed * 977 + 5);
  const particles: Particles = {
    count,
    sx: new Float32Array(count),
    sy: new Float32Array(count),
    ph1: new Float32Array(count),
    ph2: new Float32Array(count),
    ph3: new Float32Array(count),
    fa: new Uint8Array(count),
    fb: new Uint8Array(count),
    fk: new Uint8Array(count),
    art: compileEmitter(img),
  };
  for (let i = 0; i < count; i++) {
    const p = mask[Math.floor(pr() * mask.length)];
    particles.sx[i] = p % w;
    particles.sy[i] = Math.floor(p / w);
    particles.ph1[i] = pr();
    particles.ph2[i] = pr();
    particles.ph3[i] = pr();
    particles.fa[i] = pr() < 0.5 ? 1 : 2;
    particles.fb[i] = pr() < 0.6 ? 1 : 2;
    particles.fk[i] = pr() < 0.5 ? 0 : 1;
  }
  return particles;
}

/** Particles, Fireflies style (Emitter is emitter.ts). */
export function renderParticles(img: PixelImage, z: Zone, c: CompiledZone, pt: Particles, phase: number, out: Uint32Array, lag: Float32Array | null) {
  const def = getBehaviour("particles");
  const P = (id: string) => param(z.params, def, id);
  const motion = P("motion");
  const cyc = cycles(P("speed"));
  // Some travellers cross the area once more per reference loop.
  const fast = cycles(P("speed") + 1);
  const dist = P("distance");
  const vari = P("variation");
  const shape = P("size");
  const glow = P("glow");
  const blink = P("blink");
  const color = hexToPacked(z.color);
  const { w, h } = img;
  const { x0, y0, x1, y1 } = c.bbox;
  const H = y1 - y0 + 1;

  const own = shape === 3 ? cutouts(z) : [];

  const plot = (x: number, y: number, a: number, col = color) => {
    if (x < 0 || y < 0 || x >= w || y >= h || a <= 0) return;
    const i = y * w + x;
    out[i] = blend(out[i], col, a);
  };

  // Amount socket (sockets.ts): how many show at each moment of the loop.
  const gate = amountGate(z, img, c);
  // Brightness socket: one blink, drawn by hand.
  const drawn = plug(z, "@shape", img, c, 1 / cyc);
  const pl: Place = { x: 0, y: 0, r: 0.5, p: -1 };
  for (let i = 0; i < pt.count; i++) {
    if (gate && !gate(hash(i, z.seed, 97), phase, pt.sx[i], pt.sy[i])) continue;
    // Wave: each one a little later, by where it lives.
    const ph = lag ? phase - lag[pt.sy[i] * w + pt.sx[i]] / cyc : phase;
    let x: number;
    let y: number;
    const sp = vari > 0.3 && pt.fk[i] ? fast : cyc;
    if (motion === 0) {
      x = pt.sx[i] + dist * Math.sin(TAU * (pt.fa[i] * cyc * ph + pt.ph1[i]));
      y = pt.sy[i] + dist * 0.7 * Math.sin(TAU * (pt.fb[i] * cyc * ph + pt.ph2[i]));
    } else {
      const dirY = motion === 1 ? 1 : -1;
      let ty = (pt.sy[i] - y0 + dirY * sp * ph * H) % H;
      if (ty < 0) ty += H;
      y = y0 + ty;
      x = pt.sx[i] + dist * 0.5 * Math.sin(TAU * (pt.fa[i] * cyc * ph + pt.ph1[i]));
    }
    const X = Math.round(x);
    const Y = Math.round(y);
    if (motion !== 0) {
      // Travellers only show inside the painted area.
      if (X < x0 || X > x1 || Y < 0 || Y >= h || !c.inZone[Y * w + X]) continue;
    }
    // Blink in three crisp levels rather than a smooth fade.
    // Brightness socket plugged in: its value is the brightness, Blink and all.
    let raw: number;
    if (drawn) {
      const u = pt.fb[i] * 2 * cyc * ph + pt.ph3[i];
      pl.x = X;
      pl.y = Y;
      raw = clamp(drawn(u - Math.floor(u), pl), 0, 1);
    } else {
      const b = 0.5 + 0.5 * Math.sin(TAU * (pt.fb[i] * 2 * cyc * ph + pt.ph3[i]));
      raw = 1 - blink * (1 - b);
    }
    const a = raw > 0.7 ? 1 : raw > 0.4 ? 0.55 : raw > 0.2 ? 0.25 : 0;
    if (a <= 0) continue;

    const g = glow * a * 0.45;
    if (own.length) {
      // A picked shape: whole, in its own colours, the light around it too.
      const cut = own[Math.floor(hash(i, z.seed, 98) * own.length)];
      if (g > 0.02) for (const [dx, dy] of ringAround(cut.cells)) plot(X + dx, Y + dy, g, cut.core);
      for (let j = 0; j < cut.cells.length; j++) plot(X + cut.cells[j][0], Y + cut.cells[j][1], a, cut.colours[j]);
      continue;
    }
    if (g > 0.02) {
      const ring = shape === 1
        ? [[-1, 0], [-1, 1], [2, 0], [2, 1], [0, -1], [1, -1], [0, 2], [1, 2]]
        : shape === 2
          ? [[-2, 0], [2, 0], [0, -2], [0, 2], [-1, -1], [1, -1], [-1, 1], [1, 1]]
          : [[-1, 0], [1, 0], [0, -1], [0, 1]];
      for (const [dx, dy] of ring) plot(X + dx, Y + dy, g);
    }
    plot(X, Y, a);
    if (shape === 1) {
      plot(X + 1, Y, a);
      plot(X, Y + 1, a);
      plot(X + 1, Y + 1, a);
    } else if (shape === 2) {
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) plot(X + dx, Y + dy, a * 0.6);
    }
  }
}

export const particlesMode: Mode<Particles> = {
  overlay: true,
  compile: (img, zone, c) => (c.mask.length > 0 ? compileParticles(img, zone, c.mask) : null),
  render: (img, z, c, s, t, out) =>
    param(z.params, getBehaviour("particles"), "style") === 1
      ? renderEmitter(img, z, c, s, t, out, effectLag(img, z, c))
      : renderParticles(img, z, c, s, t, out, effectLag(img, z, c)),
};
