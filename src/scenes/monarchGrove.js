// PLACEHOLDER: not built yet
export default {
  id: 'monarch-grove',
  title: 'Monarch Grove',
  subtitle: 'Winter firs hung with butterflies, waking in the first warm sun',
  swatch: ['#2c4a34', '#f08a28'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
