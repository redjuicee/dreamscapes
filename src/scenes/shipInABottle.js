// PLACEHOLDER: not built yet
export default {
  id: 'ship-in-a-bottle',
  title: 'Ship in a Bottle',
  subtitle: 'A tiny ship under full sail, on a tiny sea inside the glass',
  swatch: ['#1d4a5c', '#e8b878'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
