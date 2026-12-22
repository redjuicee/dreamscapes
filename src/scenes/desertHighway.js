// Placeholder: the real scene is being built on its own branch.
export default {
  id: 'desert-highway',
  title: 'Desert Highway',
  subtitle: 'Coming soon',
  swatch: ['#c8703a', '#8cc0e8'],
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
