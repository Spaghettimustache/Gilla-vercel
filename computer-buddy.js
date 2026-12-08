export function createComputerBuddy(THREE, faceUrl) {
  const buddy = new THREE.Group();
  buddy.name = 'Experiment 9000 computer buddy';
  const shell = new THREE.MeshStandardMaterial({ color: 0x263640, roughness: 0.84, metalness: 0.18 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x101a22, roughness: 0.8 });
  const cyan = new THREE.MeshBasicMaterial({ color: 0x57e5ee });
  const lime = new THREE.MeshBasicMaterial({ color: 0xa8dc55 });
  const box = (w, h, d, x, y, z, mat, parent = buddy) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
  box(0.72, 0.12, 0.48, 0, 0.12, 0, dark);
  box(0.52, 0.58, 0.38, 0, 0.47, 0, shell);
  box(0.68, 0.1, 0.44, 0, 0.77, 0, cyan);
  box(0.24, 0.42, 0.24, -0.48, 1.08, 0, shell).rotation.z = -0.24;
  box(0.24, 0.42, 0.24, 0.48, 1.08, 0, shell).rotation.z = 0.24;
  for (const x of [-0.5, 0.5]) {
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), x < 0 ? lime : cyan);
    hand.position.set(x, 0.85, -0.01);
    buddy.add(hand);
  }
  box(1.48, 1.28, 0.48, 0, 1.56, 0, shell);
  box(1.23, 1.06, 0.035, 0, 1.58, 0.253, dark);
  const faceTexture = new THREE.TextureLoader().load(faceUrl);
  faceTexture.colorSpace = THREE.SRGBColorSpace;
  faceTexture.anisotropy = 4;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.0), new THREE.MeshBasicMaterial({ map: faceTexture, toneMapped: false }));
  face.position.set(0, 1.58, 0.277);
  buddy.add(face);
  box(0.11, 0.08, 0.045, -0.52, 1.05, 0.29, cyan);
  box(0.11, 0.08, 0.045, 0.52, 1.05, 0.29, lime);
  const canvas = document.createElement('canvas');
  canvas.width = 1200; canvas.height = 190;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#101a22'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#57e5ee'; ctx.lineWidth = 10; ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);
  ctx.fillStyle = '#c8e5e6'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = 'bold 49px monospace';
  ctx.fillText('i will talk soon! - experiment 9000', 600, 98);
  const noteTexture = new THREE.CanvasTexture(canvas);
  noteTexture.colorSpace = THREE.SRGBColorSpace;
  const plaque = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.36, 0.09), dark);
  plaque.position.set(0, 2.48, -0.03);
  buddy.add(plaque);
  const note = new THREE.Mesh(new THREE.PlaneGeometry(1.94, 0.29), new THREE.MeshBasicMaterial({ map: noteTexture, toneMapped: false }));
  note.position.set(0, 2.48, 0.022);
  buddy.add(note);
  box(0.08, 0.08, 0.1, -0.96, 2.48, 0.05, cyan);
  box(0.08, 0.08, 0.1, 0.96, 2.48, 0.05, lime);
  buddy.position.set(0, 0, 0);
  return buddy;
}
