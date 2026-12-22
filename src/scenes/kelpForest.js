// Placeholder: the real scene is being built on its own branch.
export default {
  id: 'kelp-forest',
  title: 'Kelp Forest',
  subtitle: 'Coming soon',
  swatch: ['#1d5a4a', '#d8c070'],
  seed: 1,
  build() {
    return {
      post: { exposure: 1 },
      cameraAt(t, pos, target) {
        pos.set(0, 20, 0);
        target.set(0, 20, -100);
      },
    };
  },
};
