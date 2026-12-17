/**
 * Geometry and matrices for the homepage's small 3D gear assembly
 * (GearAssembly3D.tsx). Pure functions, no WebGL: flat-shaded triangle
 * meshes as interleaved arrays, and the few 4×4 matrix helpers the renderer
 * needs (column-major, as WebGL expects).
 */

/** A triangle mesh: 3 floats of position and 3 of normal per vertex. */
export interface Mesh {
  positions: Float32Array;
  normals: Float32Array;
  vertexCount: number;
}

type Vec3 = [number, number, number];

class MeshBuilder {
  private readonly p: number[] = [];
  private readonly n: number[] = [];

  /** One flat triangle, wound counter-clockwise as seen from outside. */
  triangle(a: Vec3, b: Vec3, c: Vec3) {
    const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nx = u[1] * v[2] - u[2] * v[1];
    const ny = u[2] * v[0] - u[0] * v[2];
    const nz = u[0] * v[1] - u[1] * v[0];
    const len = Math.hypot(nx, ny, nz) || 1;
    for (const vertex of [a, b, c]) {
      this.p.push(vertex[0], vertex[1], vertex[2]);
      this.n.push(nx / len, ny / len, nz / len);
    }
  }

  /** A flat quad a-b-c-d, counter-clockwise from outside. */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3) {
    this.triangle(a, b, c);
    this.triangle(a, c, d);
  }

  /**
   * A prism between z = z0 and z = z1 whose cross-section is the ring
   * between `outer` and `inner` — two closed outlines with the same number
   * of points, each point of `inner` at the same angle as its `outer` point
   * (so every face strip is a simple quad). With `inner` null it is solid.
   */
  ring(outer: [number, number][], inner: [number, number][] | null, z0: number, z1: number) {
    const count = outer.length;
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      const [ox0, oy0] = outer[i];
      const [ox1, oy1] = outer[j];
      // the outer wall
      this.quad([ox0, oy0, z0], [ox1, oy1, z0], [ox1, oy1, z1], [ox0, oy0, z1]);
      if (inner) {
        const [ix0, iy0] = inner[i];
        const [ix1, iy1] = inner[j];
        // front (z1) and back (z0) faces
        this.quad([ix0, iy0, z1], [ox0, oy0, z1], [ox1, oy1, z1], [ix1, iy1, z1]);
        this.quad([ox0, oy0, z0], [ix0, iy0, z0], [ix1, iy1, z0], [ox1, oy1, z0]);
        // the bore wall, facing the axis
        this.quad([ix1, iy1, z0], [ix0, iy0, z0], [ix0, iy0, z1], [ix1, iy1, z1]);
      } else {
        this.triangle([0, 0, z1], [ox0, oy0, z1], [ox1, oy1, z1]);
        this.triangle([0, 0, z0], [ox1, oy1, z0], [ox0, oy0, z0]);
      }
    }
  }

  build(): Mesh {
    return {
      positions: new Float32Array(this.p),
      normals: new Float32Array(this.n),
      vertexCount: this.p.length / 3,
    };
  }
}

const circle = (radius: number, segments: number, phase = 0): [number, number][] =>
  Array.from({ length: segments }, (_, i) => {
    const a = phase + (i / segments) * Math.PI * 2;
    return [radius * Math.cos(a), radius * Math.sin(a)];
  });

/**
 * The outline of a spur gear with `teeth` teeth of module `module`: a tooth
 * centred on angle 0, then every 2π/teeth. Each tooth is a trapezoid
 * between the root and tip circles, with `rootSteps` points along the root
 * between teeth: 3 + rootSteps points per tooth, counter-clockwise.
 */
export function gearOutline(teeth: number, module: number, rootSteps = 3): [number, number][] {
  const pitchRadius = (teeth * module) / 2;
  const tip = pitchRadius + module;
  const root = pitchRadius - 1.25 * module;
  const pitch = (Math.PI * 2) / teeth;
  const at = (r: number, a: number): [number, number] => [r * Math.cos(a), r * Math.sin(a)];
  const points: [number, number][] = [];
  for (let i = 0; i < teeth; i++) {
    const a = i * pitch;
    points.push(at(root, a - 0.25 * pitch), at(tip, a - 0.11 * pitch), at(tip, a + 0.11 * pitch));
    // up to, not including, the next tooth's first root point
    for (let s = 0; s < rootSteps; s++) {
      points.push(at(root, a + (0.25 + (0.5 * s) / rootSteps) * pitch));
    }
  }
  return points;
}

/** The angle of each outline point, so a matching bore circle can be built. */
const anglesOf = (outline: [number, number][]) => outline.map(([x, y]) => Math.atan2(y, x));

/**
 * A spur gear `width` thick (centred on z = 0) with a bore of `boreRadius`,
 * and a raised hub of `hubRadius` standing `hubDepth` proud on both faces.
 */
export function gearMesh(
  teeth: number,
  module: number,
  width: number,
  boreRadius: number,
  hubRadius: number,
  hubDepth: number,
): Mesh {
  const builder = new MeshBuilder();
  const outline = gearOutline(teeth, module);
  const bore = anglesOf(outline).map((a): [number, number] => [boreRadius * Math.cos(a), boreRadius * Math.sin(a)]);
  builder.ring(outline, bore, -width / 2, width / 2);
  const hubOuter = circle(hubRadius, 48);
  const hubInner = circle(boreRadius, 48);
  builder.ring(hubOuter, hubInner, width / 2, width / 2 + hubDepth);
  builder.ring(hubOuter, hubInner, -width / 2 - hubDepth, -width / 2);
  return builder.build();
}

/** A solid cylinder (an axle) along z, centred on z = 0. */
export function cylinderMesh(radius: number, length: number, segments = 32): Mesh {
  const builder = new MeshBuilder();
  builder.ring(circle(radius, segments), null, -length / 2, length / 2);
  return builder.build();
}

/* --- 4×4 matrices, column-major ---------------------------------------------------- */

export type Mat4 = Float32Array;

export function identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

export function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

export function translation(x: number, y: number, z: number): Mat4 {
  const m = identity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
}

export function rotationX(a: number): Mat4 {
  const m = identity();
  const c = Math.cos(a);
  const s = Math.sin(a);
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
}

export function rotationY(a: number): Mat4 {
  const m = identity();
  const c = Math.cos(a);
  const s = Math.sin(a);
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
}

export function rotationZ(a: number): Mat4 {
  const m = identity();
  const c = Math.cos(a);
  const s = Math.sin(a);
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  return m;
}

/**
 * The camera distance at which an object of bounding radius `radius` fills
 * `fill` of the canvas's shorter side, for a vertical field of view `fovY`.
 */
export function framingDistance(radius: number, fill: number, fovY: number, aspect: number): number {
  const halfVisible = radius / fill;
  return halfVisible / (Math.tan(fovY / 2) * Math.min(1, aspect));
}
