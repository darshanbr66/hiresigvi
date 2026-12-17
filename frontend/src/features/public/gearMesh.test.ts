import { describe, expect, it } from "vitest";
import { cylinderMesh, framingDistance, gearMesh, gearOutline, multiply, rotationZ, translation } from "./gearMesh";

describe("gearOutline", () => {
  it("has 3 + rootSteps points per tooth, between the root and tip circles", () => {
    const outline = gearOutline(16, 0.1, 3);
    expect(outline).toHaveLength(16 * 6);
    const radii = outline.map(([x, y]) => Math.hypot(x, y));
    // root = pitch radius − 1.25 module, tip = pitch radius + module
    expect(Math.min(...radii)).toBeCloseTo(0.8 - 0.125, 6);
    expect(Math.max(...radii)).toBeCloseTo(0.8 + 0.1, 6);
  });

  it("runs counter-clockwise with no repeated points", () => {
    const angles = gearOutline(10, 0.1).map(([x, y]) => Math.atan2(y, x));
    let total = 0;
    for (let i = 0; i < angles.length; i++) {
      // each step to the next point (closing the loop), wrapped to (−π, π]
      let step = angles[(i + 1) % angles.length] - angles[i];
      if (step <= -Math.PI) step += Math.PI * 2;
      if (step > Math.PI) step -= Math.PI * 2;
      expect(step).toBeGreaterThan(0);
      total += step;
    }
    expect(total).toBeCloseTo(Math.PI * 2, 6);
  });
});

describe("gear and axle meshes", () => {
  it.each([
    ["gear", gearMesh(16, 0.1, 0.2, 0.1, 0.24, 0.05)],
    ["axle", cylinderMesh(0.1, 0.6)],
  ])("the %s is whole triangles with unit normals", (_name, mesh) => {
    expect(mesh.vertexCount % 3).toBe(0);
    expect(mesh.positions).toHaveLength(mesh.vertexCount * 3);
    expect(mesh.normals).toHaveLength(mesh.vertexCount * 3);
    for (let i = 0; i < mesh.vertexCount; i++) {
      const n = mesh.normals.subarray(i * 3, i * 3 + 3);
      expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 5);
    }
  });

  it("faces the gear's front outward (+z) and its back away (−z)", () => {
    const mesh = gearMesh(10, 0.1, 0.2, 0.1, 0.18, 0.05);
    let front = 0;
    let back = 0;
    for (let i = 0; i < mesh.vertexCount; i++) {
      const z = mesh.positions[i * 3 + 2];
      const nz = mesh.normals[i * 3 + 2];
      if (Math.abs(z - 0.1) < 1e-6 && nz > 0.99) front++;
      if (Math.abs(z + 0.1) < 1e-6 && nz < -0.99) back++;
    }
    expect(front).toBeGreaterThan(0);
    expect(front).toBe(back);
  });
});

describe("matrices", () => {
  it("composes a translation after a rotation", () => {
    const m = multiply(translation(1, 2, 3), rotationZ(Math.PI / 2));
    // (1, 0, 0) turns to (0, 1, 0), then moves by (1, 2, 3)
    const x = m[0] * 1 + m[12];
    const y = m[1] * 1 + m[13];
    const z = m[2] * 1 + m[14];
    expect([x, y, z].map((v) => Number(v.toFixed(6)))).toEqual([1, 3, 3]);
  });

  it("frames the object to fill the requested share of the shorter side", () => {
    const fov = Math.PI / 6;
    const wide = framingDistance(1.5, 0.5, fov, 2);
    const tall = framingDistance(1.5, 0.5, fov, 0.5);
    expect(wide).toBeCloseTo(3 / Math.tan(fov / 2), 6);
    // a portrait canvas is limited by its width, so the camera stands further back
    expect(tall).toBeCloseTo(wide * 2, 6);
  });
});
