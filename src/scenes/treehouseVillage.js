// PLACEHOLDER: Treehouse Village
export default {
  id: 'treehouse-village',
  title: 'Treehouse Village',
  subtitle: 'Treehouse Village',
  swatch: ['#888888', '#cccccc'],
  seed: 2,
  build() {
    return { post: { exposure: 1 }, cameraAt(t, pos, target) { pos.set(0, 2, 10); target.set(0, 2, 0); } };
  },
};
