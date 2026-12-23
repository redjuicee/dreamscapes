// PLACEHOLDER: not built yet
export default {
  id: 'glen-viaduct',
  title: 'Glen Viaduct',
  subtitle: 'A steam train crossing a high stone viaduct over the heather',
  swatch: ['#5a4a6a', '#c88a5a'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
