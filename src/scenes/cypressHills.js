// PLACEHOLDER: not built yet
export default {
  id: 'cypress-hills',
  title: 'Cypress Hills',
  subtitle: 'Green hills folding away from a farmhouse at the end of its cypress road',
  swatch: ['#6a8a3a', '#f0c070'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
