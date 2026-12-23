// PLACEHOLDER: not built yet
export default {
  id: 'flamingo-lake',
  title: 'Flamingo Lake',
  subtitle: 'A thousand flamingos wading across a rose-coloured lake',
  swatch: ['#e88a9a', '#f8d8c0'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
