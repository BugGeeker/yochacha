import type { SkinTone } from "../../skinTone";

export type ActiveTone = Exclude<SkinTone, "off">;

// Channel offsets in sRGB. Keep the original luminance detail and alpha.
const tint = {
  natural: [0.021, 0.002, 0.033],
  peach: [0.051, 0.018, 0.081],
  sakura: [0.072, 0.048, 0.137],
} as const;

const vertex = `
attribute vec2 position;
varying vec2 uv;
void main() {
  uv = position * vec2(0.5, -0.5) + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}`;
const fragment = `
precision mediump float;
uniform sampler2D frame;
uniform vec3 tint;
varying vec2 uv;
void main() {
  vec4 pixel = texture2D(frame, uv);
  vec3 c = pixel.rgb;
  float low = min(c.r, min(c.g, c.b));
  float high = max(c.r, max(c.g, c.b));
  float range = max(high - low, 0.001);
  float saturation = range / max(high, 0.001);
  float luma = dot(c, vec3(0.299, 0.587, 0.114));
  // Opponent colours: distance along the orange arc, independent of brightness.
  float hue = (c.g - c.b) / range;
  float skin = smoothstep(0.5, 0.96, (c.r - c.b) / range)
             * smoothstep(-0.07, 0.24, hue) * (1.0 - smoothstep(0.61, 0.94, hue));
  skin *= smoothstep(0.06, 0.21, saturation) * (1.0 - smoothstep(0.61, 0.88, saturation));
  skin *= smoothstep(0.13, 0.39, luma) * (1.0 - smoothstep(0.80, 0.99, luma));
  // Avoid turning already rosy skin lilac or cool whites pink.
  vec3 lift = tint;
  lift.b = min(tint.b, tint.g + 0.78 * max(c.g - c.b, 0.0) + 0.18 * tint.b);
  vec3 shifted = c + lift * skin * min(vec3(1.0), (1.0 - c) * 7.0);
  gl_FragColor = vec4(shifted * pixel.a, pixel.a);
}`;

export function makeRenderer() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { antialias: false, depth: false });
  if (!gl) throw Error("WebGL unavailable");
  const program = gl.createProgram()!;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw Error("Shader unavailable");
  gl.useProgram(program);
  const loc = gl.getAttribLocation(program, "position");
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  const uniform = gl.getUniformLocation(program, "tint");
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  let uploaded = false;
  const paint = (
    source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
    tone: ActiveTone,
  ) => {
    const video = source instanceof HTMLVideoElement;
    const w = video
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth
        : source.width;
    const h = video
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight
        : source.height;
    if (!w || !h || Math.max(w, h) > max || gl.isContextLost())
      throw Error("Unsupported frame");
    const resized = canvas.width !== w || canvas.height !== h;
    if (resized) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    if (
      (!video || !uploaded || resized) &&
      (gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h)
    )
      throw Error("WebGL frame exceeds the drawing buffer");
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const [r, g, b] = tint[tone];
    gl.uniform3f(uniform, r, g, b);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if ((!video || !uploaded || resized) && gl.getError() !== gl.NO_ERROR)
      throw Error("Texture upload failed");
    uploaded = true;
  };
  return {
    canvas,
    paint,
    lost: () => gl.isContextLost(),
    dispose: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
  };
}
