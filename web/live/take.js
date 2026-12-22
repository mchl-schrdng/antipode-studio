import {stereoWav} from '../audio.js';

// The recorder taps the protected mix in parallel with monitoring. Its output
// stays silent. The browser does not need a microphone or a recording service.
const takeProcessor = 'antipode-live-take-v1';
const takeModules = new WeakMap();

function installTakeProcessor(context) {
  return context.audioWorklet.addModule(new URL('./tap.js', import.meta.url));
}

// Only the main thread touches storage. Each committed block is read back as
// a file-backed Blob before releasing the corresponding in-memory snapshot.
const batchBytes = 1024 * 1024;
const memorySeconds = 6 * 60;
const diskSeconds = 30 * 60;

function openScratch() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('antipode.live.scratch', 1);
    let expired = false;
    const timeout = setTimeout(() => { expired = true; reject(); }, 4000);
    request.onupgradeneeded = () => request.result.createObjectStore('blocks');
    request.onerror = () => { clearTimeout(timeout); reject(); };
    request.onsuccess = () => {
      clearTimeout(timeout);
      if (expired) request.result.close();
      else resolve(request.result);
    };
  });
}

function transaction(db, mode, perform) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('blocks', mode);
    const request = perform(tx.objectStore('blocks'));
    const timer = setTimeout(() => {
      try { tx.abort(); } catch { /* Already committed. */ }
      reject();
    }, 4000);
    tx.oncomplete = () => { clearTimeout(timer); resolve(request.result); };
    tx.onabort = () => { clearTimeout(timer); reject(); };
  });
}

class TakeBlocks {
  blocks = [];
  tail = [];
  size = 0;
  queued = 0;
  writing = Promise.resolve();
  constructor(onFailure) {
    this.onFailure = onFailure;
    // Some locked-down browser contexts throw even on reading indexedDB.
    try { this.offline = !globalThis.indexedDB; }
    catch { this.offline = true; }
  }

  fallback() {
    if (this.offline) return;
    this.offline = true;
    this.onFailure();
  }

  append(bytes) {
    this.tail.push(bytes);
    this.size += bytes.byteLength;
    if (this.size < batchBytes) return;
    const index = this.blocks.push(new Blob(this.tail)) - 1;
    this.tail = [];
    this.size = 0;
    if (this.offline) return;
    // Never let a slow disk build an unlimited queue or delay the audio thread.
    if (this.queued >= 3) return this.fallback();
    this.queued++;
    this.writing = this.writing.then(async () => {
      if (this.offline) return;
      this.db ??= await openScratch();
      // A stale tab must never substitute another recording's PCM.
      const key = crypto.randomUUID();
      await transaction(this.db, 'readwrite', store => {
        if (index === 0) store.clear(); // Recover scratch space from an abandoned recording.
        return store.put(this.blocks[index], key);
      });
      const stored = await transaction(this.db, 'readonly', store => store.get(key));
      if (!(stored instanceof Blob) || stored.size !== this.blocks[index].size) throw new Error();
      this.blocks[index] = stored;
    }).catch(() => this.fallback()).finally(() => { this.queued--; });
  }

  async finish() {
    await this.writing;
    const pcm = new Blob([...this.blocks, ...this.tail]);
    if (this.db) {
      try { await transaction(this.db, 'readwrite', store => store.clear()); }
      catch { /* The next recording also clears the temporary store. */ }
      finally { this.db.close(); }
    }
    return pcm;
  }
}

export class TakeRecorder {
  constructor(context, masterNode, onLimit = () => {}) {
    this.context = context;
    this.master = masterNode;
    this.onLimit = onLimit;
    this.active = null;
  }

  async prepare() {
    const context = this.context;
    if (!context.audioWorklet) throw new Error('Recording is unavailable in this browser.');
    if (!takeModules.has(context)) {
      takeModules.set(context, installTakeProcessor(context).catch(error => {
        takeModules.delete(context);
        throw error;
      }));
    }
    await takeModules.get(context);
  }

  start(when = this.context.currentTime) {
    if (this.active) throw new Error('Recording is already in progress.');
    if (!Number.isFinite(when)) throw new TypeError('Invalid recording start time.');
    const {context, master} = this;
    const rate = context.sampleRate;
    const blocks = new TakeBlocks(() => {
      if (take.frames >= memorySeconds * rate) storageLimit();
    });
    const limit = blocks.offline ? memorySeconds : diskSeconds;
    const node = new AudioWorkletNode(context, takeProcessor, {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      channelCount: 2, channelCountMode: 'explicit',
      processorOptions: {start: Math.round(when * rate), maxFrames: limit * rate},
    });

    let resolve;
    const done = new Promise(ready => { resolve = ready; });
    const take = {node, done, blocks, first: null, frames: 0};
    const storageLimit = () => release(new Error('Storage limit reached. Recording stopped. Download the WAV.'));
    const fail = () => release(new Error('Recording interrupted. Check the audio file.'));
    const release = (error, limit = false) => {
      if (take.closed) return;
      take.closed = true;
      take.error = error;
      clearTimeout(take.timer);
      node.port.onmessage = node.onprocessorerror = null;
      node.port.close();
      try { master.disconnect(node); } catch { /* The master may already be detached. */ }
      node.disconnect();
      resolve();
      if (limit && !take.result) this.onLimit();
      else if (error && !take.result) this.onLimit(error);
    };
    take.fail = fail;
    node.onprocessorerror = fail;
    node.port.onmessage = ({data}) => {
      if (data.done) return release(undefined, data.limit);
      if (data.gap) return fail();
      take.first ??= data.frame;
      if (take.first + take.frames !== data.frame) return fail();
      const count = blocks.offline ? Math.min(data.count, memorySeconds * rate - take.frames) : data.count;
      take.frames += count;
      blocks.append(new Uint8Array(data.bytes, 0, count * 4));
      if (blocks.offline && limit === diskSeconds && take.frames >= memorySeconds * rate) storageLimit();
    };
    try {
      master.connect(node);
      node.connect(context.destination);
      this.active = take;
    } catch (error) {
      release();
      throw error;
    }
  }

  async finish(when = this.context.currentTime) {
    const take = this.active;
    if (!take) return null;
    if (take.result) return take.result;
    if (!Number.isFinite(when)) throw new TypeError('Invalid recording end time.');
    const rate = this.context.sampleRate;
    const stop = Math.round(when * rate);
    if (!take.closed) {
      take.timer = setTimeout(take.fail, 2000 + Math.max(0, when - this.context.currentTime) * 1000);
      take.node.port.postMessage(stop);
    }
    take.result = take.done.then(async () => {
      const blocks = await take.blocks.finish();
      this.active = null;
      // The stop message can arrive after the quantum containing the boundary.
      const frames = Math.min(take.frames, stop - take.first);
      if (frames <= 0) {
        if (take.error) throw take.error;
        return null;
      }
      const pcm = blocks.slice(0, 4 * frames);
      const blob = stereoWav(rate, frames, pcm);
      const result = {blob, seconds: frames / rate};
      if (take.error) result.warning = take.error.message;
      return result;
    });
    return take.result;
  }
}
