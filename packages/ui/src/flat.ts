import { renderPalette, type PaletteId } from '@irvis/core';
import { surfaceGrid, type SurfaceFrame, type SurfaceGrid } from './surface.ts';

/**
 * How a pixel of the sharp view is coloured: from its temperature in the
 * palette (`PALETTE`), from its temperature in grey (`GREY`, outside a
 * highlighted area), or as the flat view painted it (`PAINTED`: the isotherm,
 * uncertain pixels, pixels without a temperature).
 */
export const PALETTE = 0;
export const GREY = 1;
export const PAINTED = 2;

/**
 * Sorts every pixel of a frame into `PALETTE`, `GREY` or `PAINTED` by
 * comparing the colour the flat view painted with the palette's colour for its
 * temperature, so the sharp view smooths only what the palette coloured.
 */
export function pixelClasses(frame: SurfaceFrame): Uint8Array {
  const { celsius, rgba, range, palette } = frame;
  const coloured = renderPalette(celsius, range, palette);
  const grey = palette === 'white-hot' ? coloured : renderPalette(celsius, range, 'white-hot');
  const same = (a: Uint8ClampedArray | Uint8Array, i: number) =>
    a[i] === rgba[i] &&
    a[i + 1] === rgba[i + 1] &&
    a[i + 2] === rgba[i + 2] &&
    a[i + 3] === rgba[i + 3];
  const classes = new Uint8Array(celsius.length);
  for (let p = 0; p < celsius.length; p++) {
    const i = p * 4;
    classes[p] = !Number.isFinite(celsius[p])
      ? PAINTED
      : same(coloured, i)
        ? PALETTE
        : same(grey, i)
          ? GREY
          : PAINTED;
  }
  return classes;
}

/** Rows 0 and 1 of the lookup texture: the palette's 256 colours, then White Hot's. */
export function paletteTable(palette: PaletteId): Uint8Array<ArrayBuffer> {
  const index = Float64Array.from({ length: 256 }, (_, i) => i);
  const range = { minCelsius: 0, maxCelsius: 256 };
  const table = new Uint8Array(256 * 2 * 4);
  table.set(renderPalette(index, range, palette), 0);
  table.set(renderPalette(index, range, 'white-hot'), 256 * 4);
  return table;
}

/** The frame turned as shown, with its pixel classes, ready for `FlatRenderer.update`. */
export function flatGrid(frame: SurfaceFrame): SurfaceGrid & { extra: Uint8Array<ArrayBuffer> } {
  return surfaceGrid(frame, pixelClasses(frame)) as SurfaceGrid & {
    extra: Uint8Array<ArrayBuffer>;
  };
}

export const SHARP_NO_WEBGPU =
  'Sharp needs WebGPU, which this browser does not have. Use a recent Chrome, Edge or Safari.';
export const SHARP_NO_ADAPTER =
  'Sharp needs WebGPU, but this browser has no graphics adapter for it. Check that hardware acceleration is on.';
export const SHARP_DEVICE_LOST =
  'Sharp stopped because the graphics device was lost. Clear is shown instead.';

/** A reason the sharp view cannot run, written for the user. */
export class SharpUnavailable extends Error {}

/**
 * One triangle covers the canvas; each fragment interpolates the heights (the
 * temperatures within the colour range) of the 4 × 4 nearest pixels with
 * Catmull-Rom weights, then colours the result from the palette table, so
 * edges between temperatures stay sharp without blocks. A pixel the flat view
 * painted itself keeps its painted colour as one block.
 */
const SHADER = /* wgsl */ `
struct View {
  // contour level = x + y × height; z is 1 when contour lines are on
  contour: vec4f,
}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var heights: texture_2d<f32>;
@group(0) @binding(2) var colours: texture_2d<f32>;
@group(0) @binding(3) var classes: texture_2d<u32>;
@group(0) @binding(4) var table: texture_2d<f32>;

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> Varyings {
  let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  var out: Varyings;
  out.position = vec4f(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0);
  out.uv = corner;
  return out;
}

fn weights(t: f32) -> vec4f {
  let t2 = t * t;
  let t3 = t2 * t;
  return vec4f(
    -0.5 * t3 + t2 - 0.5 * t,
    1.5 * t3 - 2.5 * t2 + 1.0,
    -1.5 * t3 + 2.0 * t2 + 0.5 * t,
    0.5 * t3 - 0.5 * t2,
  );
}

@fragment
fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(heights));
  let last = size - vec2i(1, 1);
  let p = in.uv * vec2f(size) - 0.5;
  let nearest = clamp(vec2i(floor(p + 0.5)), vec2i(0, 0), last);
  let kind = textureLoad(classes, nearest, 0).r;
  let base = vec2i(floor(p));
  let f = p - floor(p);
  let wx = weights(f.x);
  let wy = weights(f.y);
  var height = 0.0;
  for (var j = 0; j < 4; j++) {
    for (var i = 0; i < 4; i++) {
      let at = clamp(base + vec2i(i - 1, j - 1), vec2i(0, 0), last);
      height += wx[i] * wy[j] * textureLoad(heights, at, 0).r;
    }
  }
  height = clamp(height, 0.0, 1.0);
  let row = i32(min(kind, 1u));
  let colour = textureLoad(table, vec2i(min(i32(height * 256.0), 255), row), 0).rgb;
  // A line about one screen pixel wide wherever the level crosses a whole number.
  // fwidth needs every fragment of a quad, so painted pixels are chosen only at the end.
  let level = view.contour.x + view.contour.y * height;
  let distance = abs(fract(level - 0.5) - 0.5) / max(fwidth(level), 1e-6);
  let line = (1.0 - min(distance, 1.0)) * view.contour.z;
  let shaded = vec4f(mix(colour, vec3f(0.0, 0.0, 0.0), line * 0.65), 1.0);
  return select(shaded, textureLoad(colours, nearest, 0), kind == 2u);
}
`;

/** Flag values from the WebGPU specification; see `surface.ts`. */
const FRAGMENT_STAGE = 0x2;
const BUFFER_COPY_DST = 0x8;
const BUFFER_UNIFORM = 0x40;
const TEXTURE_COPY_DST = 0x2;
const TEXTURE_BINDING = 0x4;

/** Draws a frame upscaled to the canvas with WebGPU. Temperatures are never computed here. */
export class FlatRenderer {
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly pipeline: GPURenderPipeline;
  private readonly layout: GPUBindGroupLayout;
  private readonly uniforms: GPUBuffer;
  private readonly table: GPUTexture;
  private textures: { heights: GPUTexture; colours: GPUTexture; classes: GPUTexture } | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private grid = { width: 0, height: 0 };
  private palette: PaletteId | null = null;
  private destroyed = false;

  private constructor(device: GPUDevice, canvas: HTMLCanvasElement, context: GPUCanvasContext) {
    this.device = device;
    this.canvas = canvas;
    this.context = context;
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const texture = (sampleType: GPUTextureSampleType) => ({
      visibility: FRAGMENT_STAGE,
      texture: { sampleType },
    });
    this.layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: FRAGMENT_STAGE, buffer: { type: 'uniform' } },
        { binding: 1, ...texture('unfilterable-float') },
        { binding: 2, ...texture('unfilterable-float') },
        { binding: 3, ...texture('uint') },
        { binding: 4, ...texture('unfilterable-float') },
      ],
    });
    const module = device.createShaderModule({ code: SHADER });
    this.pipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.uniforms = device.createBuffer({ size: 16, usage: BUFFER_UNIFORM | BUFFER_COPY_DST });
    this.table = device.createTexture({
      size: { width: 256, height: 2 },
      format: 'rgba8unorm',
      usage: TEXTURE_BINDING | TEXTURE_COPY_DST,
    });
  }

  /** Throws `SharpUnavailable` when the browser or the computer has no WebGPU. */
  static async create(
    canvas: HTMLCanvasElement,
    onLost: (message: string) => void,
  ): Promise<FlatRenderer> {
    if (!('gpu' in navigator)) throw new SharpUnavailable(SHARP_NO_WEBGPU);
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new SharpUnavailable(SHARP_NO_ADAPTER);
    const device = await adapter.requestDevice();
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) {
      device.destroy();
      throw new SharpUnavailable(SHARP_NO_WEBGPU);
    }
    const renderer = new FlatRenderer(device, canvas, context);
    void device.lost.then(() => {
      if (!renderer.destroyed) onLost(SHARP_DEVICE_LOST);
    });
    return renderer;
  }

  update(grid: SurfaceGrid & { extra: Uint8Array<ArrayBuffer> }, palette: PaletteId) {
    if (this.destroyed) return;
    const size = { width: grid.width, height: grid.height };
    if (grid.width !== this.grid.width || grid.height !== this.grid.height || !this.textures) {
      if (this.textures) for (const t of Object.values(this.textures)) t.destroy();
      const usage = TEXTURE_BINDING | TEXTURE_COPY_DST;
      this.textures = {
        heights: this.device.createTexture({ size, format: 'r32float', usage }),
        colours: this.device.createTexture({ size, format: 'rgba8unorm', usage }),
        classes: this.device.createTexture({ size, format: 'r8uint', usage }),
      };
      this.bindGroup = this.device.createBindGroup({
        layout: this.layout,
        entries: [
          { binding: 0, resource: { buffer: this.uniforms } },
          { binding: 1, resource: this.textures.heights.createView() },
          { binding: 2, resource: this.textures.colours.createView() },
          { binding: 3, resource: this.textures.classes.createView() },
          { binding: 4, resource: this.table.createView() },
        ],
      });
      this.grid = size;
    }
    if (palette !== this.palette) {
      this.device.queue.writeTexture(
        { texture: this.table },
        paletteTable(palette),
        { bytesPerRow: 256 * 4 },
        { width: 256, height: 2 },
      );
      this.palette = palette;
    }
    const { queue } = this.device;
    queue.writeTexture(
      { texture: this.textures.heights },
      grid.heights,
      { bytesPerRow: grid.width * 4 },
      size,
    );
    queue.writeTexture(
      { texture: this.textures.colours },
      grid.rgba,
      { bytesPerRow: grid.width * 4 },
      size,
    );
    queue.writeTexture(
      { texture: this.textures.classes },
      grid.extra,
      { bytesPerRow: grid.width },
      size,
    );
  }

  /** Draws the last grid; `contours` from `contourLevels`, or null for none. */
  render(contours: { offset: number; scale: number } | null = null) {
    if (this.destroyed || !this.bindGroup || this.canvas.width < 1 || this.canvas.height < 1)
      return;
    this.device.queue.writeBuffer(
      this.uniforms,
      0,
      new Float32Array(contours ? [contours.offset, contours.scale, 1, 0] : [0, 0, 0, 0]),
    );
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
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
