// PLACEHOLDER: not built yet
export default {
  id: 'bubble-ice',
  title: 'Bubble Ice',
  subtitle: 'White bubbles frozen in deep clear ice, below the winter peaks',
  swatch: ['#0f4f78', '#d8f0f8'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
