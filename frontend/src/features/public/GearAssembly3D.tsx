import { useEffect, useRef, useState } from "react";
import {
  cylinderMesh,
  framingDistance,
  gearMesh,
  multiply,
  perspective,
  rotationX,
  rotationY,
  rotationZ,
  translation,
  type Mat4,
  type Mesh,
} from "./gearMesh";

/**
 * A small 3D gear pair for the hero's sixth cell, drawn with plain WebGL (no
 * library): a steel 24-tooth gear driving a Zodiac-blue 14-tooth gear on
 * ochre axles, turning slowly while the pair sways a little, lit by a warm
 * key light, a cool fill and a sky/ground ambient, with a soft shadow below
 * (styles/home.css). Its bounding sphere spans about 86% of its cell's
 * shorter side (the gears themselves a little less), centred, so it reads
 * clearly while floating in generous empty space.
 *
 * Lightweight by design: the context is created only once the cell is first
 * on screen (never on phones, where the cell is hidden), and frames are
 * drawn only while it is on screen and the tab is visible. Under reduced
 * motion it draws one still frame. Without WebGL (or if the context is
 * lost) it draws nothing: the canvas and shadow are hidden, and the cell
 * stays empty. Decorative: hidden from assistive tech.
 */

const FOV = (30 * Math.PI) / 180;
const MODULE = 0.07;
const DRIVER_TEETH = 24;
const DRIVEN_TEETH = 14;
/** The pair is centred: the driver's axis left of centre, the driven gear's right. */
const DRIVER_X = -0.49;
const DRIVEN_X = DRIVER_X + ((DRIVER_TEETH + DRIVEN_TEETH) * MODULE) / 2;
const BOUNDING_RADIUS = 1.5;
/** The share of the canvas's shorter side the pair fills. */
const FILL = 0.86;
const TILT = -0.5;
/** A three-quarter view, swaying gently either side of it. */
const YAW = 0.38;
const SWAY = 0.3;
/** Seconds per turn of the driver, and per sway cycle. */
const TURN_SECONDS = 20;
const SWAY_SECONDS = 16;
/** The pose drawn under reduced motion: a three-quarter view. */
const STILL_TIME = 3.2;

const srgb = (hex: string): [number, number, number] => {
  const value = parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((c) => (c / 255) ** 2.2) as [
    number,
    number,
    number,
  ];
};

const MATERIALS = {
  steel: { color: srgb("#9aa5ae"), specular: 0.55 },
  blue: { color: srgb("#1f6f9c"), specular: 0.45 },
  brass: { color: srgb("#c7882c"), specular: 0.5 },
};

const VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
uniform mat4 uModel;
uniform mat4 uProjection;
varying vec3 vNormal;
varying vec3 vPosition;
void main() {
  vec4 position = uModel * vec4(aPosition, 1.0);
  vPosition = position.xyz;
  vNormal = mat3(uModel) * aNormal;
  gl_Position = uProjection * position;
}`;

const FRAGMENT_SHADER = `
precision mediump float;
uniform vec3 uColor;
uniform float uSpecular;
varying vec3 vNormal;
varying vec3 vPosition;
void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(-vPosition);
  vec3 key = normalize(vec3(-0.45, 0.75, 0.55));
  vec3 fill = normalize(vec3(0.7, -0.1, 0.45));
  vec3 ambient = mix(vec3(0.22, 0.2, 0.18), vec3(0.5, 0.53, 0.58), n.y * 0.5 + 0.5) * 0.5;
  float keyDiffuse = max(dot(n, key), 0.0);
  float fillDiffuse = max(dot(n, fill), 0.0);
  float specular = pow(max(dot(n, normalize(key + v)), 0.0), 40.0) * uSpecular;
  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0) * 0.12;
  vec3 color = uColor * (ambient + keyDiffuse * vec3(1.0, 0.97, 0.92) + fillDiffuse * vec3(0.75, 0.85, 1.0) * 0.3)
    + vec3(specular + rim);
  gl_FragColor = vec4(pow(color, vec3(1.0 / 2.2)), 1.0);
}`;

interface Part {
  mesh: Mesh;
  buffers: { position: WebGLBuffer; normal: WebGLBuffer };
  material: (typeof MATERIALS)[keyof typeof MATERIALS];
  /** The part's own transform, given the time in seconds. */
  place: (seconds: number) => Mat4;
}

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
}

/** Sets up the scene on `canvas`; returns a draw function, or null without WebGL. */
function createRenderer(canvas: HTMLCanvasElement): ((seconds: number) => void) | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", { alpha: true, antialias: true, premultipliedAlpha: true });
  } catch {
    gl = null;
  }
  if (!gl) return null;

  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  const aPosition = gl.getAttribLocation(program, "aPosition");
  const aNormal = gl.getAttribLocation(program, "aNormal");
  const uModel = gl.getUniformLocation(program, "uModel");
  const uProjection = gl.getUniformLocation(program, "uProjection");
  const uColor = gl.getUniformLocation(program, "uColor");
  const uSpecular = gl.getUniformLocation(program, "uSpecular");
  gl.enableVertexAttribArray(aPosition);
  gl.enableVertexAttribArray(aNormal);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.clearColor(0, 0, 0, 0);

  const upload = (mesh: Mesh) => {
    const position = gl.createBuffer() as WebGLBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, position);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
    const normal = gl.createBuffer() as WebGLBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, normal);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.normals, gl.STATIC_DRAW);
    return { position, normal };
  };

  const driverAngle = (seconds: number) => (seconds / TURN_SECONDS) * Math.PI * 2;
  // meshing: the driven gear turns the other way, faster by the tooth
  // ratio, offset half a tooth so a tooth meets a gap
  const drivenAngle = (seconds: number) =>
    -driverAngle(seconds) * (DRIVER_TEETH / DRIVEN_TEETH) + Math.PI / DRIVEN_TEETH;

  const driver = gearMesh(DRIVER_TEETH, MODULE, 0.26, 0.09, 0.26, 0.06);
  const driven = gearMesh(DRIVEN_TEETH, MODULE, 0.26, 0.09, 0.19, 0.06);
  const axle = cylinderMesh(0.09, 0.6);
  const specs: Omit<Part, "buffers">[] = [
    {
      mesh: driver,
      material: MATERIALS.steel,
      place: (s) => multiply(translation(DRIVER_X, 0, 0), rotationZ(driverAngle(s))),
    },
    {
      mesh: driven,
      material: MATERIALS.blue,
      place: (s) => multiply(translation(DRIVEN_X, 0, 0), rotationZ(drivenAngle(s))),
    },
    { mesh: axle, material: MATERIALS.brass, place: () => translation(DRIVER_X, 0, 0) },
    { mesh: axle, material: MATERIALS.brass, place: () => translation(DRIVEN_X, 0, 0) },
  ];
  const parts: Part[] = specs.map((part) => ({ ...part, buffers: upload(part.mesh) }));

  return (seconds: number) => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const aspect = width / height;
    const distance = framingDistance(BOUNDING_RADIUS, FILL, FOV, aspect);
    gl.uniformMatrix4fv(uProjection, false, perspective(FOV, aspect, distance - 4, distance + 4));
    const assembly = multiply(
      translation(0, 0, -distance),
      multiply(rotationX(TILT), rotationY(YAW + Math.sin((seconds / SWAY_SECONDS) * Math.PI * 2) * SWAY)),
    );

    for (const part of parts) {
      gl.uniformMatrix4fv(uModel, false, multiply(assembly, part.place(seconds)));
      gl.uniform3fv(uColor, part.material.color);
      gl.uniform1f(uSpecular, part.material.specular);
      gl.bindBuffer(gl.ARRAY_BUFFER, part.buffers.position);
      gl.vertexAttribPointer(aPosition, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, part.buffers.normal);
      gl.vertexAttribPointer(aNormal, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, part.mesh.vertexCount);
    }
  };
}

export function GearAssembly3D() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"idle" | "ready" | "unavailable">("idle");

  useEffect(() => {
    const canvas = canvasRef.current;
    // without IntersectionObserver there is no cheap way to know it is on
    // screen: leave the cell empty rather than animate blind
    if (!canvas || typeof IntersectionObserver === "undefined") return;

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let draw: ((seconds: number) => void) | null = null;
    let visible = false;
    let frame = 0;
    let elapsed = STILL_TIME;
    let last = 0;

    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const tick = (now: number) => {
      if (last) elapsed += Math.min(now - last, 100) / 1000;
      last = now;
      draw?.(elapsed);
      frame = requestAnimationFrame(tick);
    };
    const update = () => {
      if (!draw) return;
      if (visible && !document.hidden && !motion.matches) {
        if (!frame) {
          last = 0;
          frame = requestAnimationFrame(tick);
        }
      } else {
        stop();
        if (visible) draw(motion.matches ? STILL_TIME : elapsed);
      }
    };

    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && !draw) {
        draw = createRenderer(canvas);
        setState(draw ? "ready" : "unavailable");
      }
      update();
    });
    intersection.observe(canvas);
    // a still frame must be redrawn when the cell changes size
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => update());
    resize?.observe(canvas);
    const onLost = (event: Event) => {
      event.preventDefault();
      stop();
      draw = null;
      setState("unavailable");
    };
    canvas.addEventListener("webglcontextlost", onLost);
    document.addEventListener("visibilitychange", update);
    motion.addEventListener("change", update);

    return () => {
      stop();
      intersection.disconnect();
      resize?.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost);
      document.removeEventListener("visibilitychange", update);
      motion.removeEventListener("change", update);
    };
  }, []);

  return (
    <div className="zx-gears" data-state={state} aria-hidden="true">
      <canvas ref={canvasRef} className="zx-gears-canvas" />
    </div>
  );
}
