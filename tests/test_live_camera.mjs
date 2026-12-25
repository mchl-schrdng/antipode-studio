import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setupCamera} from '../web/live/surface.mjs';

function stream(label = 'Logitech StreamCam') {
  const track = {label, stopped:false, stop() { this.stopped = true; }};
  return {track, getTracks:() => [track], getVideoTracks:() => [track]};
}

function fixture() {
  const controller = new AbortController();
  const camera = {
    setAttribute(key,value) { this[key] = value; },
    getAttribute(key) { return this[key]; },
  };
  const video = {hidden:true, play:async () => {}};
  const span = {};
  const viewfinder = {hidden:true, querySelector:key => ({video,span})[key]};
  const device = {kind:'videoinput', label:'Logitech StreamCam', deviceId:'usb'};
  const media = {enumerateDevices:async () => [device]};
  setupCamera({getElementById:id => ({camera,viewfinder})[id]}, controller.signal, media);
  return {controller, media, device, video, span, camera, viewfinder};
}

test('preview selects the StreamCam without audio and releases it on close', async () => {
  const {camera,media,video,viewfinder} = fixture();
  const source = stream();
  let options;
  media.getUserMedia = async request => { options = request; return source; };
  assert.equal(viewfinder.hidden,true);
  await camera.onclick();
  assert.equal(options.audio,false);
  assert.deepEqual(options.video.deviceId,{exact:'usb'});
  assert.equal(video.srcObject,source);
  assert.equal(video.muted,true);
  assert.equal(video.hidden,false);
  await camera.onclick();
  assert.equal(source.track.stopped,true);
  assert.equal(video.srcObject,null);
  assert.equal(viewfinder.hidden,true);
});

test('labels revealed after permission switch to the StreamCam and release the first camera', async () => {
  const {camera,media,device,video,controller} = fixture();
  const first = stream('Built-in camera'), usb = stream();
  let allowed = false;
  media.enumerateDevices = async () => allowed ? [device] : [];
  media.getUserMedia = async ({video}) => { allowed = true; return video.deviceId ? usb : first; };
  await camera.onclick();
  assert.equal(first.track.stopped,true);
  assert.equal(video.srcObject,usb);
  controller.abort();
  assert.equal(usb.track.stopped,true);
});

test('leaving Live during permission stops the late stream without displaying it', async () => {
  const {camera,media,controller,video} = fixture();
  const late = stream();
  media.getUserMedia = async () => { controller.abort(); return late; };
  await camera.onclick();
  assert.equal(late.track.stopped,true);
  assert.equal(video.srcObject,null);
  assert.equal(video.hidden,true);
});

test('a permission error allows retry and disconnect clears the preview', async () => {
  const {camera,media,span,video} = fixture();
  media.getUserMedia = async () => { throw new DOMException('Denied','NotAllowedError'); };
  await camera.onclick();
  assert.match(span.textContent,/blocked/i);
  assert.equal(camera['aria-pressed'],'false');
  const source = stream();
  media.getUserMedia = async () => source;
  await camera.onclick();
  assert.equal(span.textContent,'');
  source.track.onended();
  assert.match(span.textContent,/disconnected/i);
  assert.equal(video.srcObject,null);
  assert.equal(camera['aria-pressed'],'false');
});
