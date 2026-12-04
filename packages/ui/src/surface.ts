import {
  measureLine,
  renderPalette,
  type PaletteId,
  type TemperatureRange,
  type TemperatureUnit,
} from '@irvis/core';
import { geometry, type Measurement } from './measurements.ts';
import type { Orientation } from './pointer.ts';

/**
 * One frame for the 3D view: the colours the flat view painted (palette,
 * isotherms, highlight and the uncertain-pixel overlay, without measurement
 * marks) and the corrected temperatures behind them, in the unrotated image.
 */
export interface SurfaceFrame {
  width: number;
  height: number;
  celsius: Float64Array;
  rgba: Uint8ClampedArray;
  range: TemperatureRange;
  orientation: Orientation;
  palette: PaletteId;
  /** True when `celsius` and `range` are changes since a reference, in kelvin. */
  difference?: boolean;
  /** The measurement objects and the selected one's id, for the line over time. */
  measurements: readonly Measurement[];
  selected: number | null;
}

/** The frame turned as the flat view shows it, ready to upload as two textures. */
export interface SurfaceGrid {
  width: number;
  height: number;
  /** 0 at the colour range's lower bound, 1 at its upper bound, clamped; 0 without a temperature. */
  heights: Float32Array<ArrayBuffer>;
  rgba: Uint8Array<ArrayBuffer>;
  /** The colour range the heights span, for contour lines. */
  range: TemperatureRange;
  /** The `extra` bytes given to `surfaceGrid`, turned with the frame. */
  extra?: Uint8Array<ArrayBuffer>;
}

/** Where the viewer looks from: angles in radians, distance in grid half-widths. */
export interface SurfaceCamera {
  azimuth: number;
  elevation: number;
  distance: number;
  /** How tall the full colour range stands, in grid half-widths. */
  height: number;
}

export const DEFAULT_SURFACE_CAMERA: SurfaceCamera = {
  azimuth: -0.5,
  elevation: 0.9,
  distance: 2.8,
  height: 0.35,
};
export const SURFACE_ELEVATION = { min: 0.1, max: 1.5 };
export const SURFACE_DISTANCE = { min: 1, max: 8 };

/**
 * Turns a frame as `FrameRenderer.present` turns the flat image (and as
 * `orientPhoto` stores a photo), so the surface lies the way the picture does,
 * and maps each temperature to a height within the colour range. `extra`, one
 * byte per pixel, is turned along into `grid.extra`.
 */
export function surfaceGrid(frame: SurfaceFrame, extra?: Uint8Array): SurfaceGrid {
  const { width, height, celsius, rgba, range, orientation } = frame;
  const { rotation, mirrorX, mirrorY } = orientation;
  const quarter = rotation % 180 !== 0;
  const w = quarter ? height : width;
  const h = quarter ? width : height;
  const heights = new Float32Array(w * h);
  const colours = new Uint8Array(w * h * 4);
  const turned = extra ? new Uint8Array(w * h) : undefined;
  const span = range.maxCelsius - range.minCelsius;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const mx = mirrorX ? width - 1 - x : x;
      const my = mirrorY ? height - 1 - y : y;
      const dx =
        rotation === 90
          ? height - 1 - my
          : rotation === 180
            ? width - 1 - mx
            : rotation === 270
              ? my
              : mx;
      const dy =
        rotation === 90
          ? mx
          : rotation === 180
            ? height - 1 - my
            : rotation === 270
              ? width - 1 - mx
              : my;
      const from = y * width + x;
      const to = dy * w + dx;
      const value = (celsius[from]! - range.minCelsius) / span;
      heights[to] = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
      colours.set(rgba.subarray(from * 4, from * 4 + 4), to * 4);
      if (turned) turned[to] = extra![from]!;
    }
  return {
    width: w,
    height: h,
    heights,
    rgba: colours,
    range: { ...range },
    ...(turned ? { extra: turned } : {}),
  };
}

/**
 * Contour lines every `step` degrees of `unit`, at whole multiples of it
 * (20.0, 20.5, 21.0 °C for a step of 0.5 °C): the level of a height h is
 * `offset + scale × h`, and a line is drawn wherever the level is a whole
 * number. Heights clamped at the range's ends get no lines of their own. For a
 * `difference` the levels are changes, so 0 is no change in every unit.
 */
export function contourLevels(
  range: TemperatureRange,
  step: number,
  unit: TemperatureUnit,
  difference = false,
): { offset: number; scale: number } {
  const span = range.maxCelsius - range.minCelsius;
  // A difference has no zero point to move: 1 K is 1 °C and 1.8 °F.
  const lowest =
    unit === 'F'
      ? range.minCelsius * 1.8 + (difference ? 0 : 32)
      : unit === 'K' && !difference
        ? range.minCelsius + 273.15
        : range.minCelsius;
  const degrees = unit === 'F' ? span * 1.8 : span;
  return { offset: lowest / step, scale: degrees / step };
}

/** How many frames the line over time keeps: 8 s of a 25 fps camera. */
export const LINE_HISTORY = 200;

/**
 * The line the line over time follows: the selected measurement if it is a
 * line, else the first line; null without one. `key` changes when the line,
 * the frame size or whether the frame holds differences does, which starts a
 * new history.
 */
export function historyLine(
  frame: SurfaceFrame,
): { key: string; from: { x: number; y: number }; to: { x: number; y: number } } | null {
  const lines = frame.measurements.filter((m) => m.kind === 'Line');
  const line = lines.find((m) => m.id === frame.selected) ?? lines[0];
  if (!line) return null;
  const { from, to } = geometry(line, frame);
  return {
    key: `${line.id}:${from.x},${from.y}:${to.x},${to.y}:${frame.width}x${frame.height}:${frame.difference ? 'difference' : 'temperature'}`,
    from,
    to,
  };
}

/** The temperatures along `line` in a frame, from its start to its end; NaN where there is none. */
export function lineProfile(
  frame: SurfaceFrame,
  line: { from: { x: number; y: number }; to: { x: number; y: number } },
): Float64Array {
  return measureLine(
    { width: frame.width, height: frame.height, celsius: frame.celsius, uncertain: null },
    line.from,
    line.to,
  ).celsius;
}

/**
 * The line over time as a grid: one column per point along the line, one row
 * per frame with the newest last (nearest the default eye), heights within the
 * colour range and colours from the palette, as the image surface has them.
 */
export function historyGrid(
  rows: readonly Float64Array[],
  range: TemperatureRange,
  palette: PaletteId,
): SurfaceGrid {
  const width = rows[0]?.length ?? 0;
  const values = new Float64Array(width * rows.length);
  rows.forEach((row, i) => values.set(row, i * width));
  const span = range.maxCelsius - range.minCelsius;
  const heights = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const value = (values[i]! - range.minCelsius) / span;
    heights[i] = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  }
  const rgba = new Uint8Array(renderPalette(values, range, palette).buffer);
  return { width, height: rows.length, heights, rgba, range: { ...range } };
}

/** Contour steps the views offer, in degrees of the display unit; 0 is off. */
export const CONTOUR_STEPS = [0, 0.5, 1, 2, 5] as const;

/** Column-major 4 × 4 matrices, as WGSL's `mat4x4f` reads them. */
export type Matrix = Float32Array<ArrayBuffer>;

export function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column++)
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row]! * b[column * 4 + k]!;
      out[column * 4 + row] = sum;
    }
  return out;
}

/** A perspective projection to WebGPU's clip space, whose depth runs from 0 to 1. */
export function perspective(
  fieldOfView: number,
  aspect: number,
  near: number,
  far: number,
): Matrix {
  const f = 1 / Math.tan(fieldOfView / 2);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = far / (near - far);
  out[11] = -1;
  out[14] = (near * far) / (near - far);
  return out;
}

type Vector = [number, number, number];
const subtract = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalize = (a: Vector): Vector => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

/** A view matrix for an eye at `eye` looking at `target`, with z up. */
export function lookAt(eye: Vector, target: Vector): Matrix {
  const back = normalize(subtract(eye, target));
  const right = normalize(cross([0, 0, 1], back));
  const up = cross(back, right);
  return new Float32Array([
    right[0],
    up[0],
    back[0],
    0,
    right[1],
    up[1],
    back[1],
    0,
    right[2],
    up[2],
    back[2],
    0,
    -dot(right, eye),
    -dot(up, eye),
    -dot(back, eye),
    1,
  ]);
}

/** The eye on its orbit: azimuth 0 looks from below the image's bottom edge towards its top. */
export function surfaceEye(camera: SurfaceCamera): Vector {
  const { azimuth, elevation, distance } = camera;
  return [
    distance * Math.cos(elevation) * Math.sin(azimuth),
    -distance * Math.cos(elevation) * Math.cos(azimuth),
    distance * Math.sin(elevation),
  ];
}

/** The eye looks at the middle of the grid, a little above its floor. */
export function surfaceTarget(camera: SurfaceCamera): Vector {
  return [0, 0, camera.height * 0.4];
}

export function viewProjection(camera: SurfaceCamera, aspect: number): Matrix {
  return multiply(
    perspective(0.75, aspect, 0.05, 30),
    lookAt(surfaceEye(camera), surfaceTarget(camera)),
  );
}

export const NO_WEBGPU =
  'The 3D view needs WebGPU, which this browser does not have. Use a recent Chrome, Edge or Safari.';
export const NO_ADAPTER =
  'The 3D view needs WebGPU, but this browser has no graphics adapter for it. Check that hardware acceleration is on.';
export const DEVICE_LOST =
  'The 3D view stopped because the graphics device was lost. Choose Flat, then 3D, to start it again.';

/** A reason the 3D view cannot run, written for the user. */
export class SurfaceUnavailable extends Error {}

/**
 * The grid is drawn without vertex buffers: each cell of `width - 1` by
 * `height - 1` is two triangles, and the vertex shader finds its pixel from
 * `vertex_index`, reads its height and colour from the textures and works out
 * the slope from the neighbouring heights for the light.
 */
const SHADER = /* wgsl */ `
struct View {
  matrix: mat4x4f,
  // width, height, height scale, unused
  grid: vec4f,
  // contour level = x + y × height; z is 1 when contour lines are on
  contour: vec4f,
}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var heights: texture_2d<f32>;
@group(0) @binding(2) var colours: texture_2d<f32>;

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) colour: vec3f,
  @location(1) normal: vec3f,
  @location(2) height: f32,
}

fn heightAt(x: i32, y: i32) -> f32 {
  let last = vec2i(textureDimensions(heights)) - vec2i(1, 1);
  return textureLoad(heights, clamp(vec2i(x, y), vec2i(0, 0), last), 0).r;
}

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> Varyings {
  var corners = array<vec2u, 6>(
    vec2u(0u, 0u), vec2u(0u, 1u), vec2u(1u, 0u),
    vec2u(1u, 0u), vec2u(0u, 1u), vec2u(1u, 1u),
  );
  let columns = u32(view.grid.x) - 1u;
  let cell = index / 6u;
  let corner = corners[index % 6u];
  let x = i32(cell % columns + corner.x);
  let y = i32(cell / columns + corner.y);
  // The longer side spans -1 to 1; image rows grow downwards, the surface's y upwards.
  let spacing = 2.0 / max(view.grid.x - 1.0, view.grid.y - 1.0);
  let scale = view.grid.z;
  let level = heightAt(x, y);
  let position = vec3f(
    (f32(x) - (view.grid.x - 1.0) / 2.0) * spacing,
    ((view.grid.y - 1.0) / 2.0 - f32(y)) * spacing,
    level * scale,
  );
  let slopeX = (heightAt(x + 1, y) - heightAt(x - 1, y)) * scale / (2.0 * spacing);
  let slopeY = (heightAt(x, y - 1) - heightAt(x, y + 1)) * scale / (2.0 * spacing);
  var out: Varyings;
  out.position = view.matrix * vec4f(position, 1.0);
  out.colour = textureLoad(colours, vec2i(x, y), 0).rgb;
  out.normal = vec3f(-slopeX, -slopeY, 1.0);
  out.height = level;
  return out;
}

@fragment
fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  let light = normalize(vec3f(-0.4, -0.5, 0.75));
  let shade = 0.7 + 0.3 * max(dot(normalize(in.normal), light), 0.0);
  // A line about one screen pixel wide wherever the level crosses a whole number.
  let level = view.contour.x + view.contour.y * in.height;
  let distance = abs(fract(level - 0.5) - 0.5) / max(fwidth(level), 1e-6);
  let line = (1.0 - min(distance, 1.0)) * view.contour.z;
  return vec4f(mix(in.colour * shade, vec3f(0.0, 0.0, 0.0), line * 0.65), 1.0);
}
`;

const SAMPLES = 4;
/**
 * Flag values from the WebGPU specification. TypeScript's DOM library types the
 * WebGPU interfaces but does not declare the GPUShaderStage, GPUBufferUsage and
 * GPUTextureUsage namespaces that hold them.
 */
const VERTEX_STAGE = 0x1;
const FRAGMENT_STAGE = 0x2;
const BUFFER_COPY_DST = 0x8;
const BUFFER_UNIFORM = 0x40;
const TEXTURE_COPY_DST = 0x2;
const TEXTURE_BINDING = 0x4;
const TEXTURE_RENDER_ATTACHMENT = 0x10;

/** Draws a `SurfaceGrid` on a canvas with WebGPU. Temperatures are never computed here. */
export class SurfaceRenderer {
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly format: GPUTextureFormat;
  private readonly pipeline: GPURenderPipeline;
  private readonly layout: GPUBindGroupLayout;
  private readonly uniforms: GPUBuffer;
  private heights: GPUTexture | null = null;
  private colours: GPUTexture | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private targets: { width: number; height: number; colour: GPUTexture; depth: GPUTexture } | null =
    null;
  private grid = { width: 0, height: 0 };
  private shownRange: TemperatureRange | null = null;
  private destroyed = false;

  private constructor(device: GPUDevice, canvas: HTMLCanvasElement, context: GPUCanvasContext) {
    this.device = device;
    this.canvas = canvas;
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    // Premultiplied with a transparent clear: the stage shows around the surface.
    context.configure({ device, format: this.format, alphaMode: 'premultiplied' });
    this.layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: VERTEX_STAGE | FRAGMENT_STAGE,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: VERTEX_STAGE,
          texture: { sampleType: 'unfilterable-float' },
        },
        {
          binding: 2,
          visibility: VERTEX_STAGE,
          texture: { sampleType: 'unfilterable-float' },
        },
      ],
    });
    const module = device.createShaderModule({ code: SHADER });
    this.pipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: SAMPLES },
    });
    this.uniforms = device.createBuffer({
      size: 96,
      usage: BUFFER_UNIFORM | BUFFER_COPY_DST,
    });
  }

  /** Throws `SurfaceUnavailable` when the browser or the computer has no WebGPU. */
  static async create(
    canvas: HTMLCanvasElement,
    onLost: (message: string) => void,
  ): Promise<SurfaceRenderer> {
    if (!('gpu' in navigator)) throw new SurfaceUnavailable(NO_WEBGPU);
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new SurfaceUnavailable(NO_ADAPTER);
    const device = await adapter.requestDevice();
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) {
      device.destroy();
      throw new SurfaceUnavailable(NO_WEBGPU);
    }
    const renderer = new SurfaceRenderer(device, canvas, context);
    void device.lost.then(() => {
      if (!renderer.destroyed) onLost(DEVICE_LOST);
    });
    return renderer;
  }

  update(grid: SurfaceGrid) {
    if (this.destroyed) return;
    if (grid.width !== this.grid.width || grid.height !== this.grid.height) {
      this.heights?.destroy();
      this.colours?.destroy();
      const size = { width: grid.width, height: grid.height };
      const usage = TEXTURE_BINDING | TEXTURE_COPY_DST;
      this.heights = this.device.createTexture({ size, format: 'r32float', usage });
      this.colours = this.device.createTexture({ size, format: 'rgba8unorm', usage });
      this.bindGroup = this.device.createBindGroup({
        layout: this.layout,
        entries: [
          { binding: 0, resource: { buffer: this.uniforms } },
          { binding: 1, resource: this.heights.createView() },
          { binding: 2, resource: this.colours.createView() },
        ],
      });
      this.grid = size;
    }
    this.shownRange = { ...grid.range };
    const size = { width: grid.width, height: grid.height };
    this.device.queue.writeTexture(
      { texture: this.heights! },
      grid.heights,
      { bytesPerRow: grid.width * 4 },
      size,
    );
    this.device.queue.writeTexture(
      { texture: this.colours! },
      grid.rgba,
      { bytesPerRow: grid.width * 4 },
      size,
    );
  }

  /** The colour range of the last grid uploaded, if any. */
  range(): TemperatureRange | null {
    return this.shownRange;
  }

  /** Shows nothing, for when there is no surface to draw. */
  clear() {
    if (this.destroyed || this.canvas.width < 1 || this.canvas.height < 1) return;
    const encoder = this.device.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [
          {
            view: this.context.getCurrentTexture().createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      })
      .end();
    this.device.queue.submit([encoder.finish()]);
  }

  /** Draws the surface; `contours` from `contourLevels`, or null for none. */
  render(camera: SurfaceCamera, contours: { offset: number; scale: number } | null = null) {
    const { width, height } = this.canvas;
    if (this.destroyed || !this.bindGroup || width < 1 || height < 1) return;
    if (this.grid.width < 2 || this.grid.height < 2) return;
    if (!this.targets || this.targets.width !== width || this.targets.height !== height) {
      this.targets?.colour.destroy();
      this.targets?.depth.destroy();
      const size = { width, height };
      const usage = TEXTURE_RENDER_ATTACHMENT;
      this.targets = {
        width,
        height,
        colour: this.device.createTexture({
          size,
          format: this.format,
          sampleCount: SAMPLES,
          usage,
        }),
        depth: this.device.createTexture({
          size,
          format: 'depth24plus',
          sampleCount: SAMPLES,
          usage,
        }),
      };
    }
    const data = new Float32Array(24);
    data.set(viewProjection(camera, width / height));
    data.set([this.grid.width, this.grid.height, camera.height, 0], 16);
    if (contours) data.set([contours.offset, contours.scale, 1, 0], 20);
    this.device.queue.writeBuffer(this.uniforms, 0, data);
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.targets.colour.createView(),
          resolveTarget: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'discard',
        },
      ],
      depthStencilAttachment: {
        view: this.targets.depth.createView(),
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw((this.grid.width - 1) * (this.grid.height - 1) * 6);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    // Not unconfigure(): a renderer created for the same canvas meanwhile (React mounts
    // effects twice in development) may have configured its context already.
    this.device.destroy();
  }
}
