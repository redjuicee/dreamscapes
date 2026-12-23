// PLACEHOLDER: Star Animals
export default {
  id: 'star-animals',
  title: 'Star Animals',
  subtitle: 'Star Animals',
  swatch: ['#888888', '#cccccc'],
  seed: 2,
  build() {
    return { post: { exposure: 1 }, cameraAt(t, pos, target) { pos.set(0, 2, 10); target.set(0, 2, 0); } };
  },
};
