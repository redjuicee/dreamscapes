// PLACEHOLDER: not built yet
export default {
  id: 'knitted-hills',
  title: 'Knitted Hills',
  subtitle: 'Woollen fields under a woollen sky, every stitch in place',
  swatch: ['#c86a5a', '#f0dcc0'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
