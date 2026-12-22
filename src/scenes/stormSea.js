// Placeholder: the real scene is being built on its own branch.
export default {
  id: 'storm-sea',
  title: 'Storm Sea',
  subtitle: 'Coming soon',
  swatch: ['#2c3a3c', '#9fb8b0'],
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
