// PLACEHOLDER: Penguin Shore
export default {
  id: 'penguin-shore',
  title: 'Penguin Shore',
  subtitle: 'Penguin Shore',
  swatch: ['#888888', '#cccccc'],
  seed: 2,
  build() {
    return { post: { exposure: 1 }, cameraAt(t, pos, target) { pos.set(0, 2, 10); target.set(0, 2, 0); } };
  },
};
