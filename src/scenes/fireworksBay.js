// PLACEHOLDER: not built yet
export default {
  id: 'fireworks-bay',
  title: 'Fireworks Bay',
  subtitle: 'Fireworks opening over a dark bay, and again in the water',
  swatch: ['#0c1230', '#ff9a5a'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
