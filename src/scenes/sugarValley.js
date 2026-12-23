// PLACEHOLDER: Sugar Valley
export default {
  id: 'sugar-valley',
  title: 'Sugar Valley',
  subtitle: 'Sugar Valley',
  swatch: ['#888888', '#cccccc'],
  seed: 2,
  build() {
    return { post: { exposure: 1 }, cameraAt(t, pos, target) { pos.set(0, 2, 10); target.set(0, 2, 0); } };
  },
};
