// Placeholder: the real scene is being built on its own branch.
export default {
  id: 'firefly-creek',
  title: 'Firefly Creek',
  subtitle: 'Coming soon',
  swatch: ['#0c2418', '#d8f060'],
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
