// PLACEHOLDER: Moss Garden
export default {
  id: 'moss-garden',
  title: 'Moss Garden',
  subtitle: 'Moss Garden',
  swatch: ['#888888', '#cccccc'],
  seed: 2,
  build() {
    return { post: { exposure: 1 }, cameraAt(t, pos, target) { pos.set(0, 2, 10); target.set(0, 2, 0); } };
  },
};
