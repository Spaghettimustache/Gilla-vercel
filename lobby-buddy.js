import { createComputerBuddy } from './computer-buddy.js';

export function createLobbyBuddy(THREE, scene, position, facing) {
  const root = new THREE.Group();
  root.name = 'Experiment 9000 lobby buddy';
  root.position.copy(position);
  root.rotation.y = Math.atan2(facing.x, facing.z);
  root.add(createComputerBuddy(THREE, './images/experiment-9000-face.jpg'));
  scene.add(root);
  return root;
}
