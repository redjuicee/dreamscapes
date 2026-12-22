// Placeholder: the real scene is being built on its own branch.
export default {
  id: 'block-isle',
  title: 'Block Isle',
  subtitle: 'Coming soon',
  swatch: ['#4aa040', '#a8d8f8'],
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
