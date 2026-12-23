// PLACEHOLDER: not built yet
export default {
  id: 'drowned-city',
  title: 'Drowned City',
  subtitle: 'Columns and stairways asleep in clear sunlit water',
  swatch: ['#0f6a78', '#d8e8b0'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
