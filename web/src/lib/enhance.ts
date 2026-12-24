// Sharper picture on the graphics card ("anime" is done by anime4k.ts where the
// system has WebGPU, and here where it has not): every frame is scaled to the size on
// screen with a bicubic filter and then sharpened by local contrast, more where
// the picture is flat and less where an edge would ring.

export type EnhanceMode = "off" | "film" | "anime";

export const ENHANCE_LABELS: Record<EnhanceMode, string> = { off: "Выкл", film: "Чёткость", anime: "Аниме" };

const VERT = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const SCALE = `#version 300 es
precision highp float;
uniform sampler2D src;
in vec2 uv;
out vec4 color;
vec4 weights(float t) {
  float t2 = t * t, t3 = t2 * t;
  return vec4(-0.5 * t + t2 - 0.5 * t3, 1.0 - 2.5 * t2 + 1.5 * t3, 0.5 * t + 2.0 * t2 - 1.5 * t3, -0.5 * t2 + 0.5 * t3);
}
void main() {
  ivec2 size = textureSize(src, 0);
  vec2 pos = vec2(uv.x, 1.0 - uv.y) * vec2(size) - 0.5;
  ivec2 base = ivec2(floor(pos));
  vec4 wx = weights(fract(pos.x)), wy = weights(fract(pos.y));
  vec3 sum = vec3(0.0), lo = vec3(1.0), hi = vec3(0.0);
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    vec3 c = texelFetch(src, clamp(base + ivec2(x - 1, y - 1), ivec2(0), size - 1), 0).rgb;
    sum += c * wx[x] * wy[y];
    if ((x == 1 || x == 2) && (y == 1 || y == 2)) { lo = min(lo, c); hi = max(hi, c); }
  }
  color = vec4(clamp(sum, lo, hi), 1.0);
}`;

const SHARPEN = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform float amount;
uniform float lines;
out vec4 color;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), last = textureSize(src, 0) - 1;
  vec3 c = texelFetch(src, p, 0).rgb;
  vec3 n = texelFetch(src, clamp(p + ivec2(0, 1), ivec2(0), last), 0).rgb;
  vec3 s = texelFetch(src, clamp(p - ivec2(0, 1), ivec2(0), last), 0).rgb;
  vec3 e = texelFetch(src, clamp(p + ivec2(1, 0), ivec2(0), last), 0).rgb;
  vec3 w = texelFetch(src, clamp(p - ivec2(1, 0), ivec2(0), last), 0).rgb;
  vec3 lo = min(c, min(min(n, s), min(e, w))), hi = max(c, max(max(n, s), max(e, w)));
  vec3 room = sqrt(clamp(min(lo, 1.0 - hi) / max(hi, 1e-4), 0.0, 1.0));
  vec3 k = -room * amount;
  vec3 sharp = clamp((c + (n + s + e + w) * k) / (1.0 + 4.0 * k), 0.0, 1.0);
  float dark = max(0.0, dot((n + s + e + w) * 0.25 - c, LUMA));
  color = vec4(sharp * (1.0 - min(0.4, dark * lines)), 1.0);
}`;

const STRENGTH: Record<Exclude<EnhanceMode, "off">, { amount: number; lines: number }> = {
  film: { amount: 0.13, lines: 0 },
  anime: { amount: 0.18, lines: 3 },
};

// The canvas gets the pixels it is shown with, never fewer than the video has
// and never more than a 4K screen.
export function outputSize(vw: number, vh: number, boxW: number, boxH: number, dpr: number): { w: number; h: number } {
  const scale = Math.max(1, Math.min(Math.max((boxW * dpr) / vw, (boxH * dpr) / vh), 3840 / vw));
  return { w: Math.round(vw * scale), h: Math.round(vh * scale) };
}

export type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { presentedFrames: number }) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

export class Enhancer {
  private readonly gl: WebGL2RenderingContext;
  private readonly scale: WebGLProgram;
  private readonly sharpen: WebGLProgram;
  private readonly source: WebGLTexture;
  private readonly middle: WebGLTexture;
  private readonly target: WebGLFramebuffer;
  private readonly resize: ResizeObserver | null;
  private readonly video: FrameVideo;
  private request = 0;
  private presented = 0;
  private drawn = 0;
  private missed = 0;
  private slow = 0;

  // onFail: the card cannot do it, or cannot keep up.
  constructor(
    video: HTMLVideoElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly mode: Exclude<EnhanceMode, "off">,
    private readonly onFail: (reason: string) => void,
  ) {
    this.video = video as FrameVideo;
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, failIfMajorPerformanceCaveat: true, powerPreference: "high-performance" });
    if (!gl || typeof this.video.requestVideoFrameCallback !== "function") throw new Error("Видеокарта не поддерживает улучшение");
    this.gl = gl;
    this.scale = this.program(SCALE);
    this.sharpen = this.program(SHARPEN);
    this.source = this.texture();
    this.middle = this.texture();
    this.target = gl.createFramebuffer()!;
    canvas.addEventListener("webglcontextlost", this.lost);
    video.addEventListener("emptied", this.hide);
    this.resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.draw());
    this.resize?.observe(canvas);
    this.draw();
    this.next();
  }

  private program(fragment: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram()!;
    for (const [type, code] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("Видеокарта не поддерживает улучшение");
    return p;
  }

  private texture(): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    return t;
  }

  private lost = (e: Event) => {
    e.preventDefault();
    this.onFail("Видеокарта сбросила улучшение картинки");
  };

  private hide = () => {
    this.canvas.style.visibility = "hidden";
    this.presented = 0;
  };

  private next() {
    this.request = this.video.requestVideoFrameCallback!((_now, meta) => {
      this.draw();
      this.keepUp(meta.presentedFrames);
      this.next();
    });
  }

  // Frames the browser showed while the previous one was being drawn.
  private keepUp(presented: number) {
    const gap = this.presented ? presented - this.presented - 1 : 0;
    this.presented = presented;
    if (gap < 0 || gap > 8) return; // a covered window draws once a second: not a slow card
    this.missed += gap;
    if (++this.drawn < 120) return;
    this.slow = this.missed > 24 ? this.slow + 1 : 0;
    this.drawn = this.missed = 0;
    if (this.slow >= 2) this.onFail("Видеокарта не успевает — улучшение выключено");
  }

  private draw() {
    const { gl, video, canvas } = this;
    if (!video.videoWidth || video.readyState < 2 || gl.isContextLost()) return;
    const { w, h } = outputSize(video.videoWidth, video.videoHeight, canvas.clientWidth, canvas.clientHeight, window.devicePixelRatio || 1);
    gl.activeTexture(gl.TEXTURE0);
    if (canvas.width !== w || canvas.height !== h || !this.canvas.dataset.ready) {
      canvas.width = w;
      canvas.height = h;
      canvas.dataset.ready = "1";
      gl.bindTexture(gl.TEXTURE_2D, this.middle);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.middle, 0);
    }
    gl.viewport(0, 0, w, h);
    gl.bindTexture(gl.TEXTURE_2D, this.source);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.useProgram(this.scale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this.middle);
    gl.useProgram(this.sharpen);
    gl.uniform1f(gl.getUniformLocation(this.sharpen, "amount"), STRENGTH[this.mode].amount);
    gl.uniform1f(gl.getUniformLocation(this.sharpen, "lines"), STRENGTH[this.mode].lines);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    canvas.style.visibility = "visible";
  }

  destroy() {
    this.video.cancelVideoFrameCallback?.(this.request);
    this.video.removeEventListener("emptied", this.hide);
    this.canvas.removeEventListener("webglcontextlost", this.lost);
    this.resize?.disconnect();
    const { gl } = this;
    gl.deleteTexture(this.source);
    gl.deleteTexture(this.middle);
    gl.deleteFramebuffer(this.target);
    gl.deleteProgram(this.scale);
    gl.deleteProgram(this.sharpen);
    delete this.canvas.dataset.ready;
  }
}
