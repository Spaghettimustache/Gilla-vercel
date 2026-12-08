import * as THREE from 'three';

const MATERIALS = {
  shell: new THREE.MeshStandardMaterial({ color: 0x657784, metalness: 0.78, roughness: 0.3 }),
  light: new THREE.MeshStandardMaterial({ color: 0xc6d5dc, metalness: 0.72, roughness: 0.24 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x253844, metalness: 0.55, roughness: 0.42 }),
  glow: new THREE.MeshStandardMaterial({ color: 0x56f4d3, emissive: 0x087766, emissiveIntensity: 1.5, metalness: 0.25, roughness: 0.24 })
};
const GEO = {
  chest: new THREE.BoxGeometry(0.39, 0.34, 0.18),
  plate: new THREE.BoxGeometry(0.18, 0.12, 0.12),
  shoulder: new THREE.BoxGeometry(0.24, 0.18, 0.23),
  arm: new THREE.BoxGeometry(0.14, 0.26, 0.17),
  helmet: new THREE.BoxGeometry(0.30, 0.21, 0.28),
  visor: new THREE.BoxGeometry(0.22, 0.075, 0.018),
  core: new THREE.SphereGeometry(0.065, 12, 8),
  bolt: new THREE.SphereGeometry(0.018, 8, 6)
};

export function ensureMechProduct(meta) {
  meta.catalog ||= {};
  meta.catalog.cosmetics ||= [];
  let item = meta.catalog.cosmetics.find(c => c.name === 'WebsimMechSuit');
  if (!item) {
    item = { name: 'WebsimMechSuit', label: 'MECH SUIT', price: 1800, slot: 6, model: 'WebsimMechSuit' };
    meta.catalog.cosmetics.push(item);
  }
  item.label = 'MECH SUIT';
  item.price = 1800;
  item.slot = 6;
  item.model = 'WebsimMechSuit';
  item.retired = false;
  return meta.catalog.cosmetics.indexOf(item) + 1;
}

function mesh(geometry, material, x, y, z, sx = 1, sy = 1, sz = 1) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  m.scale.set(sx, sy, sz);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export function dressMechSuit(ape, record, apeLayer, mirrorOnly, firstPerson) {
  const add = (boneName, build) => {
    const bone = ape.bones.find(b => b.name === boneName);
    if (!bone) return;
    const group = new THREE.Group();
    group.quaternion.copy(ape.restRel(bone).invert());
    build(group);
    const layer = firstPerson && boneName === 'head' ? mirrorOnly : apeLayer;
    group.traverse(o => { if (o.isMesh) o.layers.set(layer); });
    bone.add(group);
    group.updateMatrixWorld(true);
    record.objs.push(group);
  };

  add('spine', g => {
    g.add(mesh(GEO.chest, MATERIALS.shell, 0, 0.015, -0.105));
    g.add(mesh(GEO.plate, MATERIALS.light, 0, 0.13, -0.207, 1.35, 1, 0.55));
    g.add(mesh(GEO.core, MATERIALS.glow, 0, 0.005, -0.213, 1, 1, 0.35));
    for (const side of [-1, 1]) {
      g.add(mesh(GEO.shoulder, MATERIALS.shell, side * 0.235, 0.14, -0.005));
      g.add(mesh(GEO.plate, MATERIALS.glow, side * 0.235, 0.145, -0.127, 0.55, 0.45, 0.45));
      g.add(mesh(GEO.bolt, MATERIALS.light, side * 0.31, 0.18, -0.112));
    }
  });
  add('head', g => {
    g.add(mesh(GEO.helmet, MATERIALS.dark, 0, 0.13, 0.015));
    g.add(mesh(GEO.visor, MATERIALS.glow, 0, 0.105, -0.132, 1, 1, 1));
    g.add(mesh(GEO.plate, MATERIALS.light, 0, 0.245, 0.005, 0.7, 0.45, 0.65));
  });
  for (const side of ['L', 'R']) {
    add('upperarm_' + side, g => {
      g.add(mesh(GEO.shoulder, MATERIALS.light, 0, -0.04, 0, 0.82, 0.78, 0.82));
      g.add(mesh(GEO.plate, MATERIALS.glow, 0, -0.04, -0.1, 0.6, 0.55, 0.45));
    });
    add('lowerarm_' + side, g => {
      g.add(mesh(GEO.arm, MATERIALS.shell, 0, -0.09, 0));
      g.add(mesh(GEO.plate, MATERIALS.light, 0, -0.08, -0.09, 0.72, 0.72, 0.45));
    });
  }
}
