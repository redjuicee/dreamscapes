// PLACEHOLDER: not built yet
export default {
  id: 'kaleidoscope',
  title: 'Kaleidoscope',
  subtitle: 'Coloured glass tumbling between mirrors, never the same twice',
  swatch: ['#7a2a8a', '#40c8c0'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
