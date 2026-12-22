// Placeholder: the real scene is being built on its own branch.
export default {
  id: 'palm-house',
  title: 'Palm House',
  subtitle: 'Coming soon',
  swatch: ['#2f6b3a', '#e8f0d8'],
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
