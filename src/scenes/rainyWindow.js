// Placeholder: the real scene is being built on its own branch.
export default {
  id: 'rainy-window',
  title: 'Rainy Window',
  subtitle: 'Coming soon',
  swatch: ['#141a2c', '#f08850'],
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
