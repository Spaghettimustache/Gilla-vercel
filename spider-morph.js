import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

// User-supplied Monster_ Weaver Gilla, by Gilla AssetRipper (Sketchfab), CC BY 4.0.
const SOURCE = 'models/gilla-spider.glb';
const state = { gltf: null, loading: null, failed: false };

export function loadGillaSpider() {
  if (state.gltf) return Promise.resolve(state.gltf);
  if (state.loading) return state.loading;
  if (state.failed) return Promise.resolve(null);
  state.loading = new GLTFLoader().loadAsync(SOURCE).then(gltf => {
    state.gltf = gltf;
    return gltf;
  }).catch(error => {
    state.failed = true;
    console.warn('Gilla Spider model', error);
    return null;
  });
  return state.loading;
}

export function createGillaSpider(scene, eyeHeight = 1.45) {
  if (!state.gltf) { loadGillaSpider(); return null; }
  const gltf = state.gltf;
  const root = new THREE.Group();
  const model = cloneSkinned(gltf.scene);
  root.add(model);
  scene.add(root);
  model.updateMatrixWorld(true);

  const mixer = new THREE.AnimationMixer(model);
  const actions = new Map();
  for (const clip of gltf.animations) {
    const action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopRepeat, Infinity);
    actions.set(clip.name.toLowerCase(), action);
  }
  const avatar = {
    root, model, morph: 'GillaSpider', walks: false, info: null, v: 0, lastHead: null,
    current: null, mixer, actions,
    anim: { mixer },
    body: { mesh: { geometry: { dispose() {} } } },
    switchTo(name, rate = 1) {
      const next = actions.get(name.toLowerCase());
      if (!next) return;
      next.setEffectiveTimeScale(rate);
      if (this.current !== next) {
        const previous = this.current;
        next.reset().play();
        if (previous) previous.crossFadeTo(next, 0.22, false);
        this.current = next;
      }
    },
    drive(headPos, headQ, _hands, dt) {
      if (this.lastHead && dt > 0) {
        const travel = headPos.clone().sub(this.lastHead); travel.y = 0;
        const measured = Math.min(10, travel.length() / dt);
        this.v += (measured - this.v) * Math.min(1, dt * 6);
      }
      this.lastHead = headPos.clone();
      const gait = this.v > 3.3 ? 'Run' : this.v > 0.32 ? 'Walk' : 'Idle';
      const rate = gait === 'Run' ? THREE.MathUtils.clamp(this.v / 3.2, 0.75, 1.6) : gait === 'Walk' ? THREE.MathUtils.clamp(this.v / 1.5, 0.65, 1.4) : 1;
      this.switchTo(gait, rate);
      mixer.update(Math.min(dt, 0.06));

      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(headQ); forward.y = 0;
      if (forward.lengthSq() > 1e-5) {
        const yaw = Math.atan2(-forward.x, -forward.z);
        root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      }
      root.updateMatrixWorld(true);
      const left = model.getObjectByName('eye_L_034'), right = model.getObjectByName('eye_R_035');
      const eye = new THREE.Vector3();
      if (left && right) eye.copy(root.worldToLocal(left.getWorldPosition(new THREE.Vector3()))).add(root.worldToLocal(right.getWorldPosition(new THREE.Vector3()))).multiplyScalar(0.5);
      else {
        const head = model.getObjectByName('head_033');
        if (head) eye.copy(root.worldToLocal(head.getWorldPosition(new THREE.Vector3())));
      }
      root.position.copy(headPos).sub(eye.applyQuaternion(root.quaternion));
      root.updateMatrixWorld(true);
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(model);
      root.parent?.remove(root);
    }
  };

  // Fit this authored, animated rig to a larger player-sized silhouette, then put its feet at local y=0.
  avatar.switchTo('Idle');
  mixer.update(0);
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(model, true);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const desiredHeight = Math.max(2.2, eyeHeight * 2);
  const scale = size.y > 1e-4 ? desiredHeight / size.y : 0.02;
  model.scale.setScalar(scale);
  model.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
  model.updateMatrixWorld(true);
  return avatar;
}
