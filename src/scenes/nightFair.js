// Placeholder: the real scene is being built on its own branch.
export default {
  id: 'night-fair',
  title: 'Night Fair',
  subtitle: 'Coming soon',
  swatch: ['#1a1840', '#ffb040'],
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
