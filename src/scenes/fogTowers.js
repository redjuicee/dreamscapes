// PLACEHOLDER: not built yet
export default {
  id: 'fog-towers',
  title: 'Towers in the Fog',
  subtitle: 'The tops of a great city standing out of a sea of morning fog',
  swatch: ['#5a6c90', '#f8c890'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
