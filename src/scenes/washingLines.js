// Placeholder: the real scene is being built on its own branch.
export default {
  id: 'washing-lines',
  title: 'Washing Lines',
  subtitle: 'Coming soon',
  swatch: ['#7ab0e0', '#f4e8d0'],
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
