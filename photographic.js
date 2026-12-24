// --- photographic camera -----------------------------------------------------
// The game is drawn through a 35 mm full-frame lens at f/2.0 instead of straight
// to the screen: the world goes into a half-float buffer with a depth texture,
// then one full-screen pass turns it into a raw-looking photograph. Everything
// here is a screen effect, so the scene geometry and the frame rate stay the
// same. LOW does not use this pipeline at all: it draws straight to the canvas
// with the cheap shaders. MEDIUM runs FXAA with no MSAA, no depth-of-field
// blur, no grain and no fringing, and adds bloom and a light focus falloff.
// HIGH and MAX add 4x MSAA, more blur taps and a wider aperture.
import * as THREE from 'three';

const QUALITY = Object.freeze({
  low:    { samples: 0, fxaa: false, bloom: false, taps: 4,  maxBlur: 0.0,  aperture: 0.0,  grain: 0.0,   handheld: 0.25, ca: 0.0,    vignette: 0.24, bloomStrength: 0.0,  sharpen: 0.0,  saturation: 1.04 },
  medium: { samples: 0, fxaa: true,  bloom: true,  taps: 4,  maxBlur: 0.55, aperture: 0.16, grain: 0.003, handheld: 0.45, ca: 0.0,    vignette: 0.36, bloomStrength: 0.20, sharpen: 0.46, saturation: 1.06 },
  high:   { samples: 4, fxaa: false, bloom: true,  taps: 8,  maxBlur: 1.25, aperture: 0.26, grain: 0.004, handheld: 0.55, ca: 0.0005, vignette: 0.44, bloomStrength: 0.28, sharpen: 0.55, saturation: 1.08 },
  max:    { samples: 4, fxaa: false, bloom: true,  taps: 10, maxBlur: 1.5,  aperture: 0.30, grain: 0.005, handheld: 0.60, ca: 0.0006, vignette: 0.46, bloomStrength: 0.32, sharpen: 0.60, saturation: 1.10 }
});

const QUAD_VERTEX = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const BRIGHT_FRAGMENT = `
  uniform sampler2D tScene;
  uniform vec2 uTexel;
  uniform float uThreshold;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tScene, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
    c += texture2D(tScene, vUv + uTexel * vec2( 1.0, -1.0)).rgb;
    c += texture2D(tScene, vUv + uTexel * vec2(-1.0,  1.0)).rgb;
    c += texture2D(tScene, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
    c *= 0.25;
    float level = max(max(c.r, c.g), c.b);
    float knee = smoothstep(uThreshold, uThreshold * 2.2, level);
    gl_FragColor = vec4(c * knee, 1.0);
  }
`;

const BLUR_FRAGMENT = `
  uniform sampler2D tSource;
  uniform vec2 uTexel;
  uniform vec2 uDirection;
  varying vec2 vUv;
  void main() {
    vec2 step = uTexel * uDirection;
    vec3 c = texture2D(tSource, vUv).rgb * 0.2270270270;
    c += texture2D(tSource, vUv + step * 1.3846153846).rgb * 0.3162162162;
    c += texture2D(tSource, vUv - step * 1.3846153846).rgb * 0.3162162162;
    c += texture2D(tSource, vUv + step * 3.2307692308).rgb * 0.0702702703;
    c += texture2D(tSource, vUv - step * 3.2307692308).rgb * 0.0702702703;
    gl_FragColor = vec4(c, 1.0);
  }
`;

const COMPOSITE_VERTEX = QUAD_VERTEX;

const COMPOSITE_FRAGMENT = `
  uniform sampler2D tScene;
  uniform sampler2D tDepth;
  uniform sampler2D tBloom;
  uniform sampler2D tDirt;
  uniform vec2 uResolution;
  uniform vec2 uTexel;
  uniform float uTime;
  uniform float uNear;
  uniform float uFar;
  uniform float uFocus;
  uniform float uAperture;
  uniform float uMaxBlur;
  uniform float uExposure;
  uniform float uGrain;
  uniform float uVignette;
  uniform float uChroma;
  uniform float uHandheld;
  uniform float uBloomStrength;
  uniform float uSaturation;
  uniform float uSharpen;
  uniform float uFxaa;
  varying vec2 vUv;

  const vec3 LUMA = vec3(0.299, 0.587, 0.114);

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453123);
  }

  vec3 sampleRaw(vec2 p) {
    return texture2D(tScene, p).rgb;
  }

  // FXAA: find the local edge direction from the four diagonal luminances and
  // blend three taps along it. LOW and MEDIUM use this instead of MSAA, which
  // keeps thin masts and runway edges smooth at a fraction of the memory.
  vec3 sampleScene(vec2 p) {
    if (uFxaa < 0.5) return sampleRaw(p);
    vec3 here = sampleRaw(p);
    float lumaM = dot(here, LUMA);
    float lumaNW = dot(sampleRaw(p + vec2(-1.0, -1.0) * uTexel), LUMA);
    float lumaNE = dot(sampleRaw(p + vec2( 1.0, -1.0) * uTexel), LUMA);
    float lumaSW = dot(sampleRaw(p + vec2(-1.0,  1.0) * uTexel), LUMA);
    float lumaSE = dot(sampleRaw(p + vec2( 1.0,  1.0) * uTexel), LUMA);
    float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
    float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
    if (lumaMax - lumaMin < max(0.04, lumaMax * 0.125)) return here;
    vec2 dir = vec2(-((lumaNW + lumaNE) - (lumaSW + lumaSE)), ((lumaNW + lumaSW) - (lumaNE + lumaSE)));
    float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * (0.25 / 8.0), 1.0 / 128.0);
    float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * uTexel;
    vec3 rgbA = 0.5 * (sampleRaw(p + dir * (1.0 / 3.0 - 0.5)) + sampleRaw(p + dir * (2.0 / 3.0 - 0.5)));
    vec3 rgbB = rgbA * 0.5 + 0.25 * (sampleRaw(p + dir * -0.5) + sampleRaw(p + dir * 0.5));
    float lumaB = dot(rgbB, LUMA);
    return (lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB;
  }

  float viewDistance(vec2 uv) {
    float raw = texture2D(tDepth, uv).x;
    float z = raw * 2.0 - 1.0;
    return (2.0 * uNear * uFar) / max(uFar + uNear - z * (uFar - uNear), 0.0001);
  }

  // Circle of confusion in pixels. A 35 mm lens wide open has almost no depth
  // of field, so the subject stays sharp and the distance melts. The radius is
  // capped so the world is still readable at speed.
  float confusion(vec2 uv) {
    float distance = viewDistance(uv);
    return clamp(abs(distance - uFocus) / max(uFocus, 0.35) * uAperture, 0.0, 1.0)
      * uMaxBlur * (uResolution.y / 1080.0);
  }

  vec3 discBlur(vec2 uv, float radius, float spin, vec3 base) {
    if (radius < 0.35) return base;
    vec3 sum = base;
    float weight = 1.0;
    for (int i = 0; i < TAPS; i++) {
      float fi = float(i);
      float angle = fi * 2.39996323 + spin;
      float step = sqrt((fi + 0.5) / float(TAPS)) * radius;
      vec2 offset = vec2(cos(angle), sin(angle)) * uTexel * step;
      float at = viewDistance(uv + offset);
      // Samples that sit on the focal plane should not smear the subject.
      float keep = smoothstep(0.0, 1.6, abs(at - uFocus) / max(uFocus, 0.35) * uAperture * uMaxBlur);
      sum += texture2D(tScene, uv + offset).rgb * keep;
      weight += keep;
    }
    return sum / weight;
  }

  vec3 aces(vec3 x) {
    const float a = 2.51;
    const float b = 0.03;
    const float c = 2.43;
    const float d = 0.59;
    const float e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
  }

  void main() {
    float t = uTime;
    vec2 uv = vUv;
    vec2 center = uv - 0.5;

    // Handheld drift: a real camera never holds still. A few pixels of sway and
    // a slow roll are enough to read as a body, not a tripod.
    float roll = (sin(t * 0.47) + 0.5 * sin(t * 1.13 + 0.7)) * 0.0015 * uHandheld;
    float cr = cos(roll), sr = sin(roll);
    uv = vec2(center.x * cr - center.y * sr, center.x * sr + center.y * cr) + 0.5;
    uv += vec2(sin(t * 0.71) + 0.6 * sin(t * 1.71), cos(t * 0.53) + 0.6 * sin(t * 0.97))
      * (uHandheld * 0.9 / uResolution.y);

    // Slight barrel curve from the lens, and a soft frame that is not perfect.
    vec2 lens = uv - 0.5;
    uv = 0.5 + lens * (1.0 + 0.010 * dot(lens, lens));

    vec3 base = sampleScene(uv);
    float radius = confusion(uv);
    vec3 color = base;
    if (radius > 0.35) {
      float spin = hash(vec2(floor(t * 24.0), 7.0)) * 6.2831853;
      color = discBlur(uv, radius, spin, base);
    }

    // Chromatic aberration grows toward the corners and with the blur, the way
    // a real lens leaves coloured fringes on high-contrast edges.
    if (uChroma > 0.000001) {
      vec2 fringe = uv - 0.5;
      float fringing = uChroma * (0.35 + 2.2 * dot(fringe, fringe)) * (1.0 + radius * 0.35);
      color.r = sampleScene(uv + fringe * fringing).r;
      color.b = sampleScene(uv - fringe * fringing).b;
    }

    // A light unsharp mask puts the fine detail back that the lens blur and the
    // tone curve take out, so the world reads sharp instead of soft.
    if (uSharpen > 0.001) {
      vec3 around = (texture2D(tScene, uv + vec2(uTexel.x, 0.0)).rgb + texture2D(tScene, uv - vec2(uTexel.x, 0.0)).rgb
        + texture2D(tScene, uv + vec2(0.0, uTexel.y)).rgb + texture2D(tScene, uv - vec2(0.0, uTexel.y)).rgb) * 0.25;
      color += (base - around) * uSharpen;
    }

    vec3 bloom = vec3(0.0);
    if (uBloomStrength > 0.0) {
      bloom = texture2D(tBloom, uv).rgb * uBloomStrength;
      // Dust and a fingerprint on the front element bloom with the highlights.
      vec3 dirt = texture2D(tDirt, uv * vec2(uResolution.x / uResolution.y, 1.0) * 0.5 + 0.5).rgb;
      bloom += dirt * (0.012 + bloom * 0.5);
    }

    // Auto exposure hunting, like a camera meter that keeps re-reading the sky.
    float flicker = 1.0 + 0.008 * sin(t * 1.9) + 0.004 * sin(t * 6.3 + 1.2);
    color *= uExposure * flicker;
    color += bloom;

    color = aces(color * 0.92);

    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    // A small highlight roll-off keeps bright cloud edges warm without washing
    // the whole frame out to grey.
    color = mix(color, vec3(1.0, 0.985, 0.955), smoothstep(0.84, 1.0, luma) * 0.10);
    // Film grade: a warm push in the lights, a cool cast in the shadows and a
    // richer palette that still keeps skin and sea tones natural.
    color.r = pow(max(color.r, 0.0), 0.965);
    color.b = pow(max(color.b, 0.0), 1.025);
    luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = mix(vec3(luma), color, uSaturation);
    // Subtle S-curve: deeper shadows, cleaner highlights, no crushed detail.
    color = clamp(color, 0.0, 1.0);
    color = mix(color, color * color * (3.0 - 2.0 * color), 0.10);
    color += vec3(0.007, 0.005, 0.004) * (1.0 - luma);

    // Uneven vignette: one side of the frame is a little darker than the other.
    float vr = length(center * vec2(1.0, 1.12));
    float side = 1.0 + 0.16 * dot(normalize(center + 0.0001), vec2(-0.7, 0.5));
    color *= 1.0 - uVignette * smoothstep(0.22, 0.92, vr) * side;

    // ISO grain. It lives in the shadows, as sensor noise does at a high ISO.
    if (uGrain > 0.0001) {
      vec2 grainSeed = gl_FragCoord.xy + vec2(t * 137.0, t * 71.0);
      float noiseA = hash(grainSeed) - 0.5;
      float noiseB = hash(gl_FragCoord.xy * 0.73 + t * 41.0) - 0.5;
      float grain = (noiseA * 0.72 + noiseB * 0.28) * uGrain * (0.55 + 1.35 * (1.0 - luma));
      color.r += grain * 1.06;
      color.g += grain;
      color.b += grain * 0.94;
    }

    gl_FragColor = vec4(max(color, 0.0), 1.0);
    #include <colorspace_fragment>
  }
`;

function makeLensDirt() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  let seed = 9277;
  const random = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  // A few soft smudges, then dust specks. The composite turns them into a very
  // faint veil, never a visible decal.
  for (let i = 0; i < 16; i++) {
    const x = random() * size, y = random() * size, r = 24 + random() * 90;
    const blob = ctx.createRadialGradient(x, y, 1, x, y, r);
    blob.addColorStop(0, 'rgba(255,255,255,' + (0.05 + random() * 0.10).toFixed(3) + ')');
    blob.addColorStop(0.55, 'rgba(255,255,255,0.03)');
    blob.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = blob;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  for (let i = 0; i < 90; i++) {
    const x = random() * size, y = random() * size, r = 0.6 + random() * 2.6;
    const dust = ctx.createRadialGradient(x, y, 0, x, y, r);
    dust.addColorStop(0, 'rgba(255,255,255,' + (0.10 + random() * 0.25).toFixed(3) + ')');
    dust.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = dust;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}

export function createPhotographicPipeline(renderer, options = {}) {
  const state = {
    quality: options.quality || 'medium',
    enabled: options.enabled !== false,
    exposure: options.exposure ?? 1.06,
    focus: 22,
    time: 0,
    width: 0,
    height: 0
  };
  const preset = () => QUALITY[state.quality] || QUALITY.medium;
  // Flight Sim Reimagined: the flight view in crash-physics mode uses a clean
  // game look (no grain, focus blur, fringing or dark vignette) like a console
  // flight sandbox, while every other mode keeps the photographic lens.
  let flightStyle = false;
  function applyLook() {
    const q = preset();
    const u = compositeMaterial.uniforms;
    u.uAperture.value = flightStyle ? 0 : q.aperture;
    u.uMaxBlur.value = flightStyle ? 0 : q.maxBlur;
    u.uGrain.value = flightStyle ? 0 : q.grain;
    u.uVignette.value = flightStyle ? Math.min(0.1, q.vignette * 0.25) : q.vignette;
    u.uChroma.value = flightStyle ? 0 : q.ca;
    u.uHandheld.value = flightStyle ? Math.min(0.2, q.handheld) : q.handheld;
    u.uBloomStrength.value = flightStyle ? q.bloomStrength * 1.1 : q.bloomStrength;
    u.uSharpen.value = flightStyle ? Math.max(0.38, q.sharpen * 0.8) : q.sharpen;
    u.uSaturation.value = flightStyle ? Math.max(1.12, q.saturation) : q.saturation;
  }

  const halfFloat = renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float');
  const colorType = halfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

  let sceneTarget = null;
  let bloomA = null;
  let bloomB = null;
  let depthTexture = null;

  const quad = new THREE.PlaneGeometry(2, 2);
  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadScene = new THREE.Scene();

  const brightMaterial = new THREE.ShaderMaterial({
    uniforms: { tScene: { value: null }, uTexel: { value: new THREE.Vector2() },     uThreshold: { value: 1.6 } },
    vertexShader: QUAD_VERTEX,
    fragmentShader: BRIGHT_FRAGMENT,
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  });
  const blurMaterial = new THREE.ShaderMaterial({
    uniforms: { tSource: { value: null }, uTexel: { value: new THREE.Vector2() }, uDirection: { value: new THREE.Vector2(1, 0) } },
    vertexShader: QUAD_VERTEX,
    fragmentShader: BLUR_FRAGMENT,
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  });
  const compositeMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: null },
      tDepth: { value: null },
      tBloom: { value: null },
      tDirt: { value: makeLensDirt() },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uTexel: { value: new THREE.Vector2() },
      uTime: { value: 0 },
      uNear: { value: 0.1 },
      uFar: { value: 220 },
      uFocus: { value: 22 },
      uAperture: { value: 0.42 },
      uMaxBlur: { value: 2.1 },
      uExposure: { value: 1.2 },
      uGrain: { value: 0.05 },
      uVignette: { value: 0.55 },
      uChroma: { value: 0.002 },
      uHandheld: { value: 1 },
      uBloomStrength: { value: 0.26 },
      uSaturation: { value: 0.9 },
      uSharpen: { value: 0.3 },
      uFxaa: { value: 1 }
    },
    vertexShader: COMPOSITE_VERTEX,
    fragmentShader: COMPOSITE_FRAGMENT,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    defines: { TAPS: 6 }
  });

  const brightQuad = new THREE.Mesh(quad, brightMaterial);
  const blurQuad = new THREE.Mesh(quad, blurMaterial);
  const compositeQuad = new THREE.Mesh(quad, compositeMaterial);
  brightQuad.frustumCulled = blurQuad.frustumCulled = compositeQuad.frustumCulled = false;
  brightQuad.name = 'photo_bright';
  blurQuad.name = 'photo_blur';
  compositeQuad.name = 'photo_composite';

  function applyQuality(name) {
    if (!QUALITY[name]) return;
    state.quality = name;
    const q = preset();
    compositeMaterial.defines.TAPS = q.taps;
    applyLook();
    compositeMaterial.uniforms.uFxaa.value = q.fxaa ? 1 : 0;
    compositeMaterial.needsUpdate = true;
    resize(true);
  }

  function disposeTargets() {
    sceneTarget?.dispose();
    bloomA?.dispose();
    bloomB?.dispose();
    depthTexture?.dispose();
    sceneTarget = bloomA = bloomB = null;
    depthTexture = null;
  }

  function resize(force = false) {
    // A disabled pipeline (phones) must not allocate any offscreen targets:
    // the half-float buffer, its depth texture and its MSAA samples are a big
    // part of what runs mobile browsers out of memory.
    if (!state.enabled) {
      disposeTargets();
      state.width = 0;
      state.height = 0;
      return;
    }
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const width = Math.max(2, Math.floor(size.x));
    const height = Math.max(2, Math.floor(size.y));
    if (!force && width === state.width && height === state.height) return;
    state.width = width;
    state.height = height;
    disposeTargets();

    depthTexture = new THREE.DepthTexture(width, height);
    depthTexture.format = THREE.DepthFormat;
    depthTexture.type = THREE.UnsignedIntType;
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;

    sceneTarget = new THREE.WebGLRenderTarget(width, height, {
      type: colorType,
      format: THREE.RGBAFormat,
      colorSpace: THREE.LinearSRGBColorSpace,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture,
      samples: preset().samples
    });
    sceneTarget.texture.generateMipmaps = false;

    const bw = Math.max(2, Math.floor(width / 4));
    const bh = Math.max(2, Math.floor(height / 4));
    const bloomOptions = {
      type: colorType,
      format: THREE.RGBAFormat,
      colorSpace: THREE.LinearSRGBColorSpace,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false
    };
    bloomA = new THREE.WebGLRenderTarget(bw, bh, bloomOptions);
    bloomB = new THREE.WebGLRenderTarget(bw, bh, bloomOptions);
    bloomA.texture.generateMipmaps = false;
    bloomB.texture.generateMipmaps = false;

    compositeMaterial.uniforms.uResolution.value.set(width, height);
    compositeMaterial.uniforms.uTexel.value.set(1 / width, 1 / height);
    brightMaterial.uniforms.uTexel.value.set(1 / width, 1 / height);
    blurMaterial.uniforms.uTexel.value.set(1 / bw, 1 / bh);
  }

  function renderPass(material, target) {
    quadScene.clear();
    quadScene.add(material === brightMaterial ? brightQuad : material === blurMaterial ? blurQuad : compositeQuad);
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(quadScene, quadCamera);
  }

  function render(scene, camera, delta = 0) {
    if (!state.enabled) {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      return;
    }
    if (!sceneTarget) resize(true);
    state.time += delta;
    const u = compositeMaterial.uniforms;
    u.uTime.value = state.time;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    u.uFocus.value = Math.max(0.6, state.focus);
    u.uExposure.value = state.exposure;

    renderer.setRenderTarget(sceneTarget);
    renderer.clear();
    renderer.render(scene, camera);

    if (preset().bloom) {
      brightMaterial.uniforms.tScene.value = sceneTarget.texture;
      brightMaterial.uniforms.uThreshold.value = halfFloat ? 1.55 : 0.8;
      renderPass(brightMaterial, bloomA);
      blurMaterial.uniforms.tSource.value = bloomA.texture;
      blurMaterial.uniforms.uDirection.value.set(1, 0);
      renderPass(blurMaterial, bloomB);
      blurMaterial.uniforms.tSource.value = bloomB.texture;
      blurMaterial.uniforms.uDirection.value.set(0, 1);
      renderPass(blurMaterial, bloomA);
      // A second, wider pair spreads the halo into a soft glare instead of a
      // tight outline around bright edges (sun, snow, runway lights, lamps).
      blurMaterial.uniforms.tSource.value = bloomA.texture;
      blurMaterial.uniforms.uDirection.value.set(1, 0);
      renderPass(blurMaterial, bloomB);
      blurMaterial.uniforms.tSource.value = bloomB.texture;
      blurMaterial.uniforms.uDirection.value.set(0, 1);
      renderPass(blurMaterial, bloomA);
      compositeMaterial.uniforms.tBloom.value = bloomA.texture;
    } else {
      compositeMaterial.uniforms.tBloom.value = bloomA ? bloomA.texture : null;
    }

    compositeMaterial.uniforms.tScene.value = sceneTarget.texture;
    compositeMaterial.uniforms.tDepth.value = sceneTarget.depthTexture;
    renderPass(compositeMaterial, null);
  }

  applyQuality(state.quality);
  resize(true);

  return {
    render,
    resize: () => resize(false),
    setQuality: applyQuality,
    setFlightStyle(value) {
      const next = value === true;
      if (next === flightStyle) return;
      flightStyle = next;
      applyLook();
    },
    setFocus(distance) { state.focus = Number.isFinite(distance) ? distance : 22; },
    setExposure(value) {
      state.exposure = Number.isFinite(value) ? value : state.exposure;
      const u = compositeMaterial.uniforms;
      u.uExposure.value = state.exposure;
    },
    setEnabled(value) {
      const next = value !== false;
      if (next === state.enabled) return;
      state.enabled = next;
      if (next) resize(true);
      else {
        disposeTargets();
        state.width = 0;
        state.height = 0;
      }
    },
    get enabled() { return state.enabled; },
    get quality() { return state.quality; },
    stats() {
      return {
        quality: state.quality,
        samples: preset().samples,
        fxaa: Boolean(preset().fxaa),
        width: state.width,
        height: state.height,
        halfFloat,
        bloom: Boolean(preset().bloom)
      };
    },
    dispose() {
      disposeTargets();
      quad.dispose();
      brightMaterial.dispose();
      blurMaterial.dispose();
      compositeMaterial.uniforms.tDirt.value.dispose();
      compositeMaterial.dispose();
    }
  };
}
