import test from "node:test";
import assert from "node:assert/strict";

import { WindowVideoDecoder } from "../public/web/media.js";

const H264_KEYFRAME = new Uint8Array([
  0, 0, 0, 1, 0x67, 0x64, 0x00, 0x2a, 0xac,
  0, 0, 0, 1, 0x68, 0xee, 0x3c, 0x80,
  0, 0, 0, 1, 0x65, 0x88, 0x84,
]);

/**
 * Runs `fn` with a fake VideoDecoder. `onDecode(decoder, chunk)` decides whether each chunk
 * produces a frame, raises an error, or is silently swallowed.
 */
function withFakeDecoder(onDecode, fn) {
  const origDecoder = globalThis.VideoDecoder;
  const origChunk = globalThis.EncodedVideoChunk;
  const origWarn = console.warn;
  const configs = [];
  console.warn = () => {};
  globalThis.EncodedVideoChunk = class {
    constructor(init) {
      Object.assign(this, init);
    }
  };
  globalThis.VideoDecoder = class {
    constructor({ output, error }) {
      this.output = output;
      this.error = error;
      this.state = "unconfigured";
      this.decodeQueueSize = 0;
    }
    configure(config) {
      this.config = config;
      this.state = "configured";
      configs.push(config.hardwareAcceleration);
    }
    decode(chunk) {
      onDecode(this, chunk);
    }
    emit(chunk) {
      this.output({ timestamp: chunk.timestamp, displayWidth: 1920, displayHeight: 1080, close() {} });
    }
    fail() {
      this.state = "closed";
      this.error(new Error("NotSupportedError"));
    }
    close() {
      this.state = "closed";
    }
  };
  try {
    fn(configs);
  } finally {
    globalThis.VideoDecoder = origDecoder;
    globalThis.EncodedVideoChunk = origChunk;
    console.warn = origWarn;
  }
}

function createDecoder() {
  const seen = { frames: 0, keyframeRequests: 0 };
  const dec = new WindowVideoDecoder(
    1,
    (wid, frame) => {
      seen.frames += 1;
      frame.close();
    },
    () => {
      seen.keyframeRequests += 1;
    }
  );
  const sendKeyframe = (ts) => dec.decodePacket(1, 0x01, ts, 3840, 2160, H264_KEYFRAME);
  return { seen, sendKeyframe };
}

test("H.264 falls back to software when hardware decoding is unsupported", () => {
  withFakeDecoder(
    (d, chunk) => (d.config.hardwareAcceleration === "prefer-hardware" ? d.fail() : d.emit(chunk)),
    (configs) => {
      const { seen, sendKeyframe } = createDecoder();
      sendKeyframe(1);
      assert.equal(seen.frames, 0);
      assert.equal(seen.keyframeRequests, 1);
      sendKeyframe(2);
      sendKeyframe(3);
      assert.equal(seen.frames, 2);
      assert.deepEqual(configs, ["prefer-hardware", "prefer-software"]);
    }
  );
});

test("H.264 falls back to software when hardware accepts chunks but never outputs", (t) => {
  let now = 10_000;
  t.mock.method(performance, "now", () => now);
  withFakeDecoder(
    (d, chunk) => {
      if (d.config.hardwareAcceleration === "prefer-software") d.emit(chunk);
    },
    (configs) => {
      const { seen, sendKeyframe } = createDecoder();
      for (let ts = 1; ts <= 12; ts++) sendKeyframe(ts);
      now += 1600;
      sendKeyframe(13); // Trips the stall reset
      sendKeyframe(14);
      assert.equal(seen.frames, 1);
      assert.deepEqual(configs, ["prefer-hardware", "prefer-software"]);
    }
  );
});

test("H.264 stays on hardware after a failure that follows decoded frames", () => {
  let failNext = false;
  withFakeDecoder(
    (d, chunk) => (failNext ? d.fail() : d.emit(chunk)),
    (configs) => {
      const { seen, sendKeyframe } = createDecoder();
      sendKeyframe(1);
      failNext = true;
      sendKeyframe(2);
      failNext = false;
      sendKeyframe(3);
      assert.equal(seen.frames, 2);
      assert.deepEqual(configs, ["prefer-hardware", "prefer-hardware"]);
    }
  );
});
