// PLACEHOLDER: not built yet
export default {
  id: 'pocket-planet',
  title: 'Pocket Planet',
  subtitle: 'A little round world turning through its own day and night',
  swatch: ['#2f6fa8', '#9fd070'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
