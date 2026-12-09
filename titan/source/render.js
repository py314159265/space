// WebGPU renderer. Buffers and pass descriptors are allocated once.
// The swapchain view is the one object WebGPU asks for every frame.

import { lookAt, perspective, multiply, copyMat, viewVectors } from "./math.js";
import { makeNoise, SUN_DIR } from "./world.js";
import { stepFish, stepBillboards, stepGlider, writeLights } from "./sim.js";
import {
  backgroundShader, terrainShader, litShader, fishShader, filamentShader,
  billboardShader, surfaceShader, godrayShader, compositeShader,
} from "./shaders.js";

const FRAME_FLOATS = 76;
const OFF = {
  camPos: 16,
  time: 19,
  camRight: 20,
  exposure: 23,
  camUp: 24,
  farFog: 27,
  camFwd: 28,
  god: 31,
  sunDir: 32,
  fovY: 35,
  lights: 36,
  lightColor: 52,
  sunUv: 68,
  resolution: 70,
  camDepth: 72,
  waveAmp: 73,
  aspect: 75,
};

const ADD = {
  color: { srcFactor: "one", dstFactor: "one", operation: "add" },
  alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
};

function upload(device, data, usage) {
  const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
  const buf = device.createBuffer({ size, usage, mappedAtCreation: true });
  new Uint8Array(buf.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  buf.unmap();
  return buf;
}

function dynamicBuffer(device, byteLength) {
  const size = Math.max(4, Math.ceil(byteLength / 4) * 4);
  return device.createBuffer({
    size,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
}

async function shaderModule(device, code, label) {
  const module = device.createShaderModule({ code, label });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === "error");
  if (errors.length) {
    throw new Error(label + ": " + errors.map((e) => e.lineNum + ":" + e.linePos + " " + e.message).join("\n"));
  }
  return module;
}

export async function startScene(canvas, world, opts) {
  if (!navigator.gpu) throw new Error("This browser has no WebGPU.");
  let adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) adapter = await navigator.gpu.requestAdapter();
  if (!adapter) adapter = await navigator.gpu.requestAdapter({ forceFallbackAdapter: true });
  if (!adapter) throw new Error("No WebGPU adapter. Try Chrome or Edge.");
  const device = await adapter.requestDevice();
  const info = adapter.info || {};
  const adapterName = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" ") || "WebGPU";
  device.addEventListener("uncapturederror", (ev) => {
    const err = ev.error || ev;
    console.error(err);
    window.__TITAN_ERROR = (err && err.message) || String(err);
  });

  const readback = !!(opts && opts.readback);
  const context = readback ? null : canvas.getContext("webgpu");
  if (!readback && !context) throw new Error("Could not create a WebGPU context.");
  const swapFormat = readback ? "rgba8unorm" : navigator.gpu.getPreferredCanvasFormat();
  const colorFormat = "rgba16float";

  const preset = world.preset;
  const frameU = new Float32Array(FRAME_FLOATS);
  const uniform = device.createBuffer({
    size: FRAME_FLOATS * 4,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const proj = new Float32Array(16);
  const view = new Float32Array(16);
  const vp = new Float32Array(16);
  const basis = new Float32Array(9);
  const vecs = new Float32Array(6);

  const noiseSize = preset.noise;
  const noiseData = makeNoise(noiseSize);
  const noiseTex = device.createTexture({
    size: [noiseSize, noiseSize],
    format: "rgba8unorm",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: noiseTex },
    noiseData,
    { bytesPerRow: noiseSize * 4, rowsPerImage: noiseSize },
    { width: noiseSize, height: noiseSize },
  );
  const noiseView = noiseTex.createView();
  const noiseSamp = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    addressModeU: "repeat",
    addressModeV: "repeat",
  });
  const postSamp = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });

  const sceneBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
    ],
  });
  const postBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
    ],
  });
  const godBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
    ],
  });
  const scenePL = device.createPipelineLayout({ bindGroupLayouts: [sceneBGL] });
  const postPL = device.createPipelineLayout({ bindGroupLayouts: [postBGL] });
  const godPL = device.createPipelineLayout({ bindGroupLayouts: [godBGL] });
  const sceneBind = device.createBindGroup({
    layout: sceneBGL,
    entries: [
      { binding: 0, resource: { buffer: uniform } },
      { binding: 1, resource: noiseView },
      { binding: 2, resource: noiseSamp },
    ],
  });

  const bg = await shaderModule(device, backgroundShader, "background");
  const terrainM = await shaderModule(device, terrainShader, "terrain");
  const litM = await shaderModule(device, litShader, "lit");
  const fishM = await shaderModule(device, fishShader, "fish");
  const filM = await shaderModule(device, filamentShader, "filament");
  const billM = await shaderModule(device, billboardShader, "billboard");
  const surfM = await shaderModule(device, surfaceShader, "surface");
  const godM = await shaderModule(device, godrayShader, "godray");
  const compM = await shaderModule(device, compositeShader, "composite");

  device.pushErrorScope("validation");
  function makePipeline(desc) {
    const target = { format: desc.target };
    if (desc.blend) target.blend = desc.blend;
    const gpu = {
      layout: desc.god ? godPL : desc.post ? postPL : scenePL,
      vertex: { module: desc.module, entryPoint: desc.vs || "vs", buffers: desc.buffers || [] },
      fragment: {
        module: desc.module,
        entryPoint: desc.fs || "fs",
        targets: [target],
      },
      primitive: { topology: "triangle-list", cullMode: desc.cull || "none" },
    };
    if (desc.depth) gpu.depthStencil = desc.depth;
    return device.createRenderPipeline(gpu);
  }

  const depthOn = { format: "depth24plus", depthWriteEnabled: true, depthCompare: "less" };
  const depthRead = { format: "depth24plus", depthWriteEnabled: false, depthCompare: "less" };
  const depthAlways = { format: "depth24plus", depthWriteEnabled: false, depthCompare: "always" };

  const pBackground = makePipeline({ module: bg, vs: "vsFull", target: colorFormat, depth: depthAlways });
  const pTerrain = makePipeline({
    module: terrainM,
    target: colorFormat,
    cull: "back",
    depth: depthOn,
    buffers: [{
      arrayStride: 24,
      attributes: [
        { shaderLocation: 0, offset: 0, format: "float32x3" },
        { shaderLocation: 1, offset: 12, format: "float32x3" },
      ],
    }],
  });
  const litBuffers = [{
    arrayStride: 52,
    attributes: [
      { shaderLocation: 0, offset: 0, format: "float32x3" },
      { shaderLocation: 1, offset: 12, format: "float32x3" },
      { shaderLocation: 2, offset: 24, format: "float32x3" },
      { shaderLocation: 3, offset: 36, format: "float32" },
      { shaderLocation: 4, offset: 40, format: "float32" },
      { shaderLocation: 5, offset: 44, format: "float32" },
      { shaderLocation: 6, offset: 48, format: "float32" },
    ],
  }];
  const pLit = makePipeline({ module: litM, target: colorFormat, cull: "back", depth: depthOn, buffers: litBuffers });
  const pFish = makePipeline({
    module: fishM,
    target: colorFormat,
    cull: "none",
    depth: depthOn,
    buffers: [
      {
        arrayStride: 40,
        attributes: [
          { shaderLocation: 0, offset: 0, format: "float32x3" },
          { shaderLocation: 1, offset: 12, format: "float32x3" },
          { shaderLocation: 2, offset: 24, format: "float32x3" },
          { shaderLocation: 3, offset: 36, format: "float32" },
        ],
      },
      {
        arrayStride: 32,
        stepMode: "instance",
        attributes: [
          { shaderLocation: 4, offset: 0, format: "float32x4" },
          { shaderLocation: 5, offset: 16, format: "float32x4" },
        ],
      },
    ],
  });
  const pFil = makePipeline({
    module: filM,
    target: colorFormat,
    cull: "none",
    depth: depthRead,
    blend: ADD,
    buffers: [
      {
        arrayStride: 8,
        attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }],
      },
      {
        arrayStride: 32,
        stepMode: "instance",
        attributes: [
          { shaderLocation: 1, offset: 0, format: "float32x4" },
          { shaderLocation: 2, offset: 16, format: "float32x4" },
        ],
      },
    ],
  });
  const pBill = makePipeline({
    module: billM,
    target: colorFormat,
    cull: "none",
    depth: depthRead,
    blend: ADD,
    buffers: [
      {
        arrayStride: 8,
        attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }],
      },
      {
        arrayStride: 32,
        stepMode: "instance",
        attributes: [
          { shaderLocation: 1, offset: 0, format: "float32x4" },
          { shaderLocation: 2, offset: 16, format: "float32x4" },
        ],
      },
    ],
  });
  const pSurf = makePipeline({
    module: surfM,
    target: colorFormat,
    cull: "none",
    depth: depthOn,
    buffers: [{
      arrayStride: 12,
      attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }],
    }],
  });
  const pGod = makePipeline({ module: godM, vs: "vsFull", target: "rgba8unorm", god: true });
  const pComp = makePipeline({ module: compM, vs: "vsFull", target: swapFormat, post: true });

  const pipeErr = await device.popErrorScope();
  if (pipeErr) throw new Error(pipeErr.message);

  const terrainVB = upload(device, world.terrain.vertices, GPUBufferUsage.VERTEX);
  const terrainIB = upload(device, world.terrain.indices, GPUBufferUsage.INDEX);
  const litVB = upload(device, world.lit.vertices, GPUBufferUsage.VERTEX);
  const litIB = upload(device, world.lit.indices, GPUBufferUsage.INDEX);
  const surfVB = upload(device, world.surface.vertices, GPUBufferUsage.VERTEX);
  const surfIB = upload(device, world.surface.indices, GPUBufferUsage.INDEX);
  const filVB = upload(device, world.ribbon.vertices, GPUBufferUsage.VERTEX);
  const filIB = upload(device, world.ribbon.indices, GPUBufferUsage.INDEX);
  const filInst = upload(device, world.filaments, GPUBufferUsage.VERTEX);
  const fishVB = upload(device, world.fishMesh.vertices, GPUBufferUsage.VERTEX);
  const fishIB = upload(device, world.fishMesh.indices, GPUBufferUsage.INDEX);
  const quadVB = upload(device, world.quad.vertices, GPUBufferUsage.VERTEX);
  const quadIB = upload(device, world.quad.indices, GPUBufferUsage.INDEX);
  const gliderIB = upload(device, world.glider.indices, GPUBufferUsage.INDEX);

  const fishCount = world.fishCount;
  const billCount = world.bubblesN + world.motesN + world.pulseN;
  const fishDyn = new Float32Array(fishCount * 8);
  const billDyn = new Float32Array(billCount * 8);
  const gliderDyn = new Float32Array(world.glider.vertices.length);
  const fishBuf = dynamicBuffer(device, fishDyn.byteLength);
  const billBuf = dynamicBuffer(device, billDyn.byteLength);
  const gliderBuf = dynamicBuffer(device, gliderDyn.byteLength);

  const clear = { r: 0.05, g: 0.016, b: 0.006, a: 1 };
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const scenePass = {
    colorAttachments: [{ view: null, loadOp: "clear", storeOp: "store", clearValue: clear }],
    depthStencilAttachment: {
      view: null,
      depthLoadOp: "clear",
      depthClearValue: 1,
      depthStoreOp: "store",
    },
  };
  const rayPass = {
    colorAttachments: [{ view: null, loadOp: "clear", storeOp: "store", clearValue: black }],
  };
  const swapPass = {
    colorAttachments: [{ view: null, loadOp: "clear", storeOp: "store", clearValue: black }],
  };

  let colorTex = null;
  let depthTex = null;
  let rayTex = null;
  let presentTex = null;
  let colorView = null;
  let depthView = null;
  let rayView = null;
  let presentView = null;
  let postBind = null;
  let godBind = null;
  let readBuf = null;
  let readBpr = 0;
  let blit = null;
  let blitCtx = null;
  let image = null;
  let curW = 0;
  let curH = 0;
  let curDW = 0;
  let curDH = 0;
  let scale = readback ? 1 : preset.scale;
  let cool = 0;
  let accum = 0;
  let counted = 0;
  let since = 0;
  const stats = { fps: 0, frameMs: 0, scale, adapter: adapterName, w: 0, h: 0 };

  function destroyTex() {
    if (colorTex) colorTex.destroy();
    if (depthTex) depthTex.destroy();
    if (rayTex) rayTex.destroy();
    if (presentTex) presentTex.destroy();
    if (readBuf) readBuf.destroy();
    colorTex = depthTex = rayTex = presentTex = readBuf = null;
  }

  function ensureTargets(cssW, cssH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let dw = Math.max(2, Math.round(cssW * dpr));
    let dh = Math.max(2, Math.round(cssH * dpr));
    const de = Math.max(dw, dh);
    if (de > 2560) {
      const s = 2560 / de;
      dw = Math.max(2, Math.round(dw * s));
      dh = Math.max(2, Math.round(dh * s));
    }
    let w = Math.max(2, Math.round(dw * scale));
    let h = Math.max(2, Math.round(dh * scale));
    const edge = Math.max(w, h);
    if (edge > preset.maxEdge) {
      const s = preset.maxEdge / edge;
      w = Math.max(2, Math.round(w * s));
      h = Math.max(2, Math.round(h * s));
    }
    if (w === curW && h === curH && dw === curDW && dh === curDH) return;
    destroyTex();
    curW = w;
    curH = h;
    curDW = dw;
    curDH = dh;
    stats.w = w;
    stats.h = h;
    stats.scale = scale;
    if (!readback && (canvas.width !== dw || canvas.height !== dh)) {
      canvas.width = dw;
      canvas.height = dh;
      context.configure({ device, format: swapFormat, alphaMode: "opaque" });
    }
    if (readback) {
      presentTex = device.createTexture({
        size: [w, h],
        format: "rgba8unorm",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      presentView = presentTex.createView();
      readBpr = Math.ceil((w * 4) / 256) * 256;
      readBuf = device.createBuffer({
        size: readBpr * h,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      if (!blit) {
        blit = document.createElement("canvas");
        blit.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:2";
        document.body.appendChild(blit);
        blitCtx = blit.getContext("2d");
      }
      blit.width = w;
      blit.height = h;
      image = blitCtx.createImageData(w, h);
    }
    colorTex = device.createTexture({
      size: [w, h],
      format: colorFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    depthTex = device.createTexture({
      size: [w, h],
      format: "depth24plus",
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const rw = Math.max(2, w >> 2);
    const rh = Math.max(2, h >> 2);
    rayTex = device.createTexture({
      size: [rw, rh],
      format: "rgba8unorm",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    colorView = colorTex.createView();
    depthView = depthTex.createView();
    rayView = rayTex.createView();
    postBind = device.createBindGroup({
      layout: postBGL,
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: colorView },
        { binding: 2, resource: rayView },
        { binding: 3, resource: postSamp },
      ],
    });
    godBind = device.createBindGroup({
      layout: godBGL,
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: colorView },
        { binding: 3, resource: postSamp },
      ],
    });
  }

  function considerScale(ms, time, locked) {
    if (locked) return;
    if (time < 1.2) return;
    accum += ms;
    counted += 1;
    since += 1;
    if (since < 24) return;
    const avg = accum / counted;
    accum = 0;
    counted = 0;
    since = 0;
    stats.frameMs = avg;
    stats.fps = 1000 / avg;
    if (avg > 18.5 && scale > 0.42) {
      scale = Math.max(0.42, scale * 0.8);
      cool = time + 4;
    } else if (avg < 11 && time > cool && scale < preset.maxScale - 0.01) {
      scale = Math.min(preset.maxScale, scale * 1.06);
    }
    stats.scale = scale;
  }

  async function render(state, dt, lockedScale) {
    const t0 = performance.now();
    ensureTargets(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);

    stepFish(state.time, world.fishSrc, fishCount, world.schools, fishDyn);
    const pose = stepBillboards(state.time, world, state.x, state.y, state.z, billDyn);
    stepGlider(state.time, world.glider.vertices, gliderDyn);
    device.queue.writeBuffer(fishBuf, 0, fishDyn);
    device.queue.writeBuffer(billBuf, 0, billDyn);
    device.queue.writeBuffer(gliderBuf, 0, gliderDyn);

    viewVectors(state.yaw, state.pitch, vecs);
    const aspect = curW / curH;
    const fov = 62 * Math.PI / 180;
    perspective(proj, fov, aspect, 0.12, 200);
    lookAt(view, basis, state.x, state.y, state.z, state.x + vecs[0], state.y + vecs[1], state.z + vecs[2]);
    multiply(vp, proj, view);
    copyMat(frameU, 0, vp);
    frameU[OFF.camPos] = state.x;
    frameU[OFF.camPos + 1] = state.y;
    frameU[OFF.camPos + 2] = state.z;
    frameU[OFF.time] = state.time;
    frameU[OFF.camRight] = basis[0];
    frameU[OFF.camRight + 1] = basis[1];
    frameU[OFF.camRight + 2] = basis[2];
    frameU[OFF.exposure] = state.exposure;
    frameU[OFF.camUp] = basis[3];
    frameU[OFF.camUp + 1] = basis[4];
    frameU[OFF.camUp + 2] = basis[5];
    frameU[OFF.farFog] = state.edge || 0;
    frameU[OFF.camFwd] = -basis[6];
    frameU[OFF.camFwd + 1] = -basis[7];
    frameU[OFF.camFwd + 2] = -basis[8];
    frameU[OFF.sunDir] = SUN_DIR[0];
    frameU[OFF.sunDir + 1] = SUN_DIR[1];
    frameU[OFF.sunDir + 2] = SUN_DIR[2];
    frameU[OFF.fovY] = fov;
    frameU[OFF.waveAmp] = state.waveAmp;
    frameU[OFF.camDepth] = Math.max(0, -state.y);
    frameU[OFF.aspect] = aspect;
    frameU[OFF.resolution] = curW;
    frameU[OFF.resolution + 1] = curH;
    const godOn = preset.godTaps > 0;
    frameU[OFF.god] = godOn ? 0.16 : 0;

    const sx = state.x + SUN_DIR[0] * 180;
    const sy = state.y + SUN_DIR[1] * 180;
    const sz = state.z + SUN_DIR[2] * 180;
    const clipX = vp[0] * sx + vp[4] * sy + vp[8] * sz + vp[12];
    const clipY = vp[1] * sx + vp[5] * sy + vp[9] * sz + vp[13];
    const clipW = vp[3] * sx + vp[7] * sy + vp[11] * sz + vp[15];
    if (clipW > 0.2) {
      const nx = clipX / clipW;
      const ny = clipY / clipW;
      frameU[OFF.sunUv] = nx * 0.5 + 0.5;
      frameU[OFF.sunUv + 1] = 0.5 - ny * 0.5;
    } else {
      frameU[OFF.sunUv] = -2;
      frameU[OFF.sunUv + 1] = -2;
    }
    writeLights(frameU, OFF.lights, OFF.lightColor, state.time, world, pose);
    device.queue.writeBuffer(uniform, 0, frameU);

    const encoder = device.createCommandEncoder();
    scenePass.colorAttachments[0].view = colorView;
    scenePass.depthStencilAttachment.view = depthView;
    const only = state.only || "";
    const show = (name) => !only || only.indexOf(name) !== -1;
    const pass = encoder.beginRenderPass(scenePass);
    pass.setBindGroup(0, sceneBind);
    if (show("bg")) {
      pass.setPipeline(pBackground);
      pass.draw(3);
    }
    if (show("terrain")) {
      pass.setPipeline(pTerrain);
      pass.setVertexBuffer(0, terrainVB);
      pass.setIndexBuffer(terrainIB, "uint16");
      pass.drawIndexed(world.terrain.indexCount);
    }
    if (show("lit")) {
      pass.setPipeline(pLit);
      pass.setVertexBuffer(0, litVB);
      pass.setIndexBuffer(litIB, "uint16");
      pass.drawIndexed(world.lit.indexCount);
    }
    if (show("glider")) {
      pass.setPipeline(pLit);
      pass.setVertexBuffer(0, gliderBuf);
      pass.setIndexBuffer(gliderIB, "uint16");
      pass.drawIndexed(world.glider.indexCount);
    }
    if (show("fish") && fishCount) {
      pass.setPipeline(pFish);
      pass.setVertexBuffer(0, fishVB);
      pass.setVertexBuffer(1, fishBuf);
      pass.setIndexBuffer(fishIB, "uint16");
      pass.drawIndexed(world.fishMesh.indexCount, fishCount);
    }
    if (show("surf")) {
      pass.setPipeline(pSurf);
      pass.setVertexBuffer(0, surfVB);
      pass.setIndexBuffer(surfIB, "uint16");
      pass.drawIndexed(world.surface.indexCount);
    }
    if (show("fil") && world.filamentCount) {
      pass.setPipeline(pFil);
      pass.setVertexBuffer(0, filVB);
      pass.setVertexBuffer(1, filInst);
      pass.setIndexBuffer(filIB, "uint16");
      pass.drawIndexed(world.ribbon.indexCount, world.filamentCount);
    }
    if (show("bill") && billCount) {
      pass.setPipeline(pBill);
      pass.setVertexBuffer(0, quadVB);
      pass.setVertexBuffer(1, billBuf);
      pass.setIndexBuffer(quadIB, "uint16");
      pass.drawIndexed(world.quad.indexCount, billCount);
    }
    pass.end();

    rayPass.colorAttachments[0].view = rayView;
    const rp = encoder.beginRenderPass(rayPass);
    if (godOn) {
      rp.setPipeline(pGod);
      rp.setBindGroup(0, godBind);
      rp.draw(3);
    }
    rp.end();

    swapPass.colorAttachments[0].view = readback ? presentView : context.getCurrentTexture().createView();
    const sp = encoder.beginRenderPass(swapPass);
    sp.setPipeline(pComp);
    sp.setBindGroup(0, postBind);
    sp.draw(3);
    sp.end();
    if (readback) {
      encoder.copyTextureToBuffer(
        { texture: presentTex },
        { buffer: readBuf, bytesPerRow: readBpr },
        [curW, curH],
      );
    }
    device.queue.submit([encoder.finish()]);
    if (readback) {
      await readBuf.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(readBuf.getMappedRange());
      const rowBytes = curW * 4;
      const dst = image.data;
      for (let y = 0; y < curH; y++) {
        dst.set(src.subarray(y * readBpr, y * readBpr + rowBytes), y * rowBytes);
      }
      blitCtx.putImageData(image, 0, 0);
      readBuf.unmap();
    }

    const ms = performance.now() - t0;
    considerScale(ms, state.time, lockedScale);
    return ms;
  }

  device.lost.then((info) => {
    console.error("device lost", info && info.message);
  });

  return { render, stats, adapterName, device };
}
