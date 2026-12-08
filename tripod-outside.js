export function createTripodOutside(THREE, scene, center, floorY) {
  const root = new THREE.Group();
  root.position.set(center.x, floorY, center.z);
  scene.add(root);
  const basic = color => new THREE.MeshBasicMaterial({ color, toneMapped: false });
  const add = (geo, mat, x, y, z, sx = 1, sy = 1, sz = 1) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z); mesh.scale.set(sx, sy, sz); root.add(mesh); return mesh;
  };
  // A quiet rural clearing, far from the indoor map: grass, a long road, tree line, and distant hills.
  add(new THREE.SphereGeometry(80, 18, 10), new THREE.MeshBasicMaterial({ color: 0x506d91, side: THREE.BackSide, depthWrite: false, toneMapped: false }), 0, 0, 0);
  add(new THREE.PlaneGeometry(190, 190), basic(0x50633c), 0, 0, 0).rotation.x = -Math.PI / 2;
  add(new THREE.BoxGeometry(9, 0.09, 150), basic(0x34373a), 0, -0.03, -3);
  add(new THREE.BoxGeometry(0.12, 0.018, 144), basic(0xaab28c), 0, 0.022, -3);
  const dash = basic(0xc2b988);
  for (let z = -72; z < 70; z += 12) add(new THREE.BoxGeometry(0.18, 0.025, 5), dash, 0, 0.04, z);

  const hillGeo = new THREE.SphereGeometry(1, 8, 5);
  const hillMats = [basic(0x394e3c), basic(0x46583c), basic(0x3c5146)];
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6, d = 67 + (i % 3) * 7;
    const h = 14 + (i * 7 % 13), w = 21 + (i * 11 % 18);
    add(hillGeo, hillMats[i % hillMats.length], Math.cos(a) * d, h * 0.45 - 0.2, Math.sin(a) * d, w, h, w * 0.72);
  }
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.32, 3.2, 6);
  const crownGeo = new THREE.ConeGeometry(2.2, 6.5, 7);
  const trunkMat = basic(0x473c2b), crownMats = [basic(0x263f32), basic(0x304a35), basic(0x3c5638)];
  let seed = 7127;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 34; i++) {
    const side = i % 2 ? 1 : -1, z = -72 + random() * 138, x = side * (18 + random() * 29);
    if (Math.abs(z + 20) < 8 && Math.abs(x) < 24) continue;
    add(trunkGeo, trunkMat, x, 1.45, z, 1, 0.85 + random() * 0.5, 1);
    add(crownGeo, crownMats[i % crownMats.length], x, 5.2, z, 0.75 + random() * 0.65, 0.9 + random() * 0.55, 0.75 + random() * 0.65);
  }
  const rockGeo = new THREE.DodecahedronGeometry(1, 0), rockMat = basic(0x666654);
  for (let i = 0; i < 18; i++) {
    const a = i * 2.399963, r = 35 + (i % 4) * 8;
    const rock = add(rockGeo, rockMat, Math.cos(a) * r, 0.45, Math.sin(a) * r, 0.7 + random(), 0.45 + random() * 0.5, 0.7 + random());
    rock.rotation.set(random(), random() * 3, random());
  }
  const sun = add(new THREE.SphereGeometry(5, 12, 8), basic(0xe6bd79), 35, 38, -15);
  sun.material.depthWrite = false;
  root.userData.tripodOutside = true;
  return { root, center: new THREE.Vector3(center.x, floorY, center.z), floorY, half: 94 };
}
