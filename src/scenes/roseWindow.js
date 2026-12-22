// Placeholder, replaced by the finished scene.
export default {
  id: 'rose-window',
  title: 'Rose Window',
  subtitle: '',
  swatch: ['#888888', '#444444'],
  seed: 1,
  build() {
    return {
      cameraAt(t, pos, target) {
        pos.set(0, 1, 0);
        target.set(0, 1, -1);
      },
    };
  },
};
