// PLACEHOLDER: not built yet
export default {
  id: 'canal-morning',
  title: 'Canal Morning',
  subtitle: 'Old painted houses and their reflections, before the boats are out',
  swatch: ['#b8583a', '#7ab0b0'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
