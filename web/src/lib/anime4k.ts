/// <reference types="@webgpu/types" />
// Anime4K: a small neural network redraws every frame on the graphics card and
// brings it to the size on screen. Loaded only when it is switched on.
import type { Anime4KPipeline } from "anime4k-webgpu";
import { outputSize, type FrameVideo } from "./enhance";

// high: the large networks. light: the medium ones, for weaker cards.
export type Anime4KLevel = "high" | "light";

// The network costs too much above this, and such video is sharp already.
export const ANIME4K_MAX_WIDTH = 2048;

const WINDOW = 72; // about three seconds of film

const VERT = `
struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn main(@builtin(vertex_index) i: u32) -> Out {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Out(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}`;
const FRAG = `
@group(0) @binding(0) var smp: sampler;
@group(0) @binding(1) var img: texture_2d<f32>;
@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
  return vec4f(textureSample(img, smp, uv).rgb, 1.0);
}`;

// Is the card behind? Judged over a window, so that one hiccup does not count.
export function tooSlow(skipped: number, drawn: number): boolean {
  return skipped > (skipped + drawn) * 0.15;
}

type Library = typeof import("anime4k-webgpu");

export class Anime4K {
  private request = 0;
  private busy = false;
  private drawn = 0;
  private skipped = 0;
  private dead = false;
  private input: GPUTexture | null = null;
  private textures: GPUTexture[] = [];
  private chain: Anime4KPipeline[] = [];
  private bind: GPUBindGroup | null = null;
  private size = "";
  private compiled: GPUComputePipeline[] = [];
  private preparing = false;
  private resizeTimer = 0;
  private readonly resize: ResizeObserver;

  private constructor(
    private readonly video: FrameVideo,
    private readonly canvas: HTMLCanvasElement,
    private device: GPUDevice,
    private readonly lib: Library,
    private readonly context: GPUCanvasContext,
    private readonly show: GPURenderPipeline,
    private readonly sampler: GPUSampler,
    private level: Anime4KLevel,
    private readonly onFail: (reason: string) => void,
  ) {
    void device.lost.then(() => this.fail("Видеокарта сбросила улучшение картинки"));
    device.addEventListener("uncapturederror", this.broken);
    video.addEventListener("emptied", this.hide);
    // Rebuilding the network on every step of a window drag would stutter.
    this.resize = new ResizeObserver(() => {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => this.draw(), 250);
    });
    this.resize.observe(canvas);
    this.draw();
    this.next();
  }

  // null: this system has no WebGPU, the simple filter should be used.
  static async start(
    video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
    onFail: (reason: string) => void,
    cancelled: () => boolean,
  ): Promise<Anime4K | null> {
    const gpu = navigator.gpu as GPU | undefined;
    if (!gpu || typeof (video as FrameVideo).requestVideoFrameCallback !== "function") return null;
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter || adapter.info?.isFallbackAdapter || cancelled()) return null;
    const lib = await import("anime4k-webgpu");
    const device = await adapter.requestDevice();
    if (cancelled()) {
      device.destroy();
      return null;
    }
    const context = canvas.getContext("webgpu");
    if (!context) {
      device.destroy();
      return null;
    }
    const format = gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: "opaque" });
    const show = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: device.createShaderModule({ code: VERT }), entryPoint: "main" },
      fragment: { module: device.createShaderModule({ code: FRAG }), entryPoint: "main", targets: [{ format }] },
    });
    const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
    return new Anime4K(video as FrameVideo, canvas, device, lib, context, show, sampler, "high", onFail);
  }

  private hide = () => {
    this.canvas.style.visibility = "hidden";
  };

  private broken = (e: GPUUncapturedErrorEvent) => {
    console.warn("anime4k:", e.error.message);
    this.fail("Видеокарта не справилась с улучшением");
  };

  private fail(reason: string) {
    if (this.dead) return;
    this.destroy();
    this.onFail(reason);
  }

  private next() {
    this.request = this.video.requestVideoFrameCallback!(() => {
      if (this.dead) return;
      this.draw();
      this.next();
    });
  }

  private release() {
    for (const t of this.textures) t.destroy();
    this.textures = [];
    this.input = null;
    this.chain = [];
    this.bind = null;
  }

  // The shaders take seconds to compile, and made the plain way they freeze the
  // whole window. So the network is first put together with tiny textures only
  // to learn which shaders it needs, those are compiled in the background, and
  // the real build then finds them ready.
  private async compile(vw: number, vh: number, w: number, h: number) {
    const { device } = this;
    const wanted: GPUComputePipelineDescriptor[] = [];
    this.withDevice(
      {
        createTexture: (d) => GPUDevice.prototype.createTexture.call(device, { ...d, size: [16, 16] }),
        createComputePipeline: (d) => {
          wanted.push(d);
          return {} as GPUComputePipeline;
        },
      },
      () => this.connect(vw, vh, w, h),
    );
    const made = await Promise.all(wanted.map((d) => device.createComputePipelineAsync(d)));
    this.compiled = made; // the driver forgets them once nobody holds them
  }

  private build(vw: number, vh: number, w: number, h: number) {
    this.release();
    // The library has no way to free its textures; they take hundreds of
    // megabytes, so they are noted as they are made.
    const { device } = this;
    const { input, chain } = this.withDevice(
      {
        createTexture: (d) => {
          const t = GPUDevice.prototype.createTexture.call(device, d);
          this.textures.push(t);
          return t;
        },
      },
      () => this.connect(vw, vh, w, h),
    );
    this.input = input;
    this.chain = chain;
    this.bind = device.createBindGroup({
      layout: this.show.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.sampler },
        { binding: 1, resource: chain[chain.length - 1].getOutputTexture().createView() },
      ],
    });
  }

  // Runs f while the device answers some calls in our way.
  private withDevice<T>(ways: Partial<Pick<GPUDevice, "createTexture" | "createComputePipeline">>, f: () => T): T {
    Object.assign(this.device, ways);
    try {
      return f();
    } finally {
      for (const k of Object.keys(ways)) delete (this.device as unknown as Record<string, unknown>)[k];
    }
  }

  private connect(vw: number, vh: number, w: number, h: number): { input: GPUTexture; chain: Anime4KPipeline[] } {
    const { device, lib } = this;
    const input = device.createTexture({
      size: [vw, vh],
      format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    if (this.level === "high") {
      const nativeDimensions = { width: vw, height: vh };
      return { input, chain: [new lib.ModeA({ device, inputTexture: input, nativeDimensions, targetDimensions: { width: w, height: h } })] };
    }
    const restore = new lib.CNNM({ device, inputTexture: input });
    const chain: Anime4KPipeline[] = [restore];
    if (w > vw * 1.2) chain.push(new lib.CNNx2M({ device, inputTexture: restore.getOutputTexture() }));
    return { input, chain };
  }

  private draw() {
    const { video, canvas, device } = this;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (this.dead || !vw || video.readyState < 2) return;
    if (vw > ANIME4K_MAX_WIDTH) {
      this.fail("Для 4K улучшение не нужно");
      return;
    }
    if (this.preparing) return;
    if (this.busy) {
      // The previous frame is still being computed: leave this one out.
      this.skipped++;
      this.keepUp();
      return;
    }
    const { w, h } = outputSize(vw, vh, canvas.clientWidth, canvas.clientHeight, window.devicePixelRatio || 1);
    const size = `${this.level}:${vw}x${vh}:${w}x${h}`;
    if (size !== this.size) {
      this.preparing = true;
      this.compile(vw, vh, w, h)
        .then(() => {
          if (this.dead) return;
          canvas.width = w;
          canvas.height = h;
          this.build(vw, vh, w, h);
          this.size = size;
          this.preparing = false;
          this.drawn = this.skipped = 0;
          this.draw();
        })
        .catch(() => this.fail("Видеокарта не справилась с улучшением"));
      return;
    }
    try {
      device.queue.copyExternalImageToTexture({ source: video }, { texture: this.input! }, [vw, vh]);
    } catch {
      this.fail("Видеокарта не справилась с улучшением");
      return;
    }
    const encoder = device.createCommandEncoder();
    for (const p of this.chain) p.pass(encoder);
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }],
    });
    pass.setPipeline(this.show);
    pass.setBindGroup(0, this.bind!);
    pass.draw(3);
    pass.end();
    this.busy = true;
    device.queue.submit([encoder.finish()]);
    const done = () => {
      this.busy = false;
    };
    device.queue.onSubmittedWorkDone().then(done, done);
    canvas.dataset.level = this.size;
    canvas.style.visibility = "visible";
    this.drawn++;
    this.keepUp();
  }

  private keepUp() {
    if (this.drawn + this.skipped < WINDOW) return;
    const slow = tooSlow(this.skipped, this.drawn);
    this.drawn = this.skipped = 0;
    if (!slow) return;
    if (this.level === "high") this.level = "light";
    else this.fail("Видеокарта не успевает — улучшение выключено");
  }

  destroy() {
    if (this.dead) return;
    this.dead = true;
    window.clearTimeout(this.resizeTimer);
    this.video.cancelVideoFrameCallback?.(this.request);
    this.video.removeEventListener("emptied", this.hide);
    this.resize.disconnect();
    this.device.removeEventListener("uncapturederror", this.broken);
    this.hide();
    this.release();
    this.compiled = [];
    this.device.destroy();
  }
}
