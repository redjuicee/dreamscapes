// PLACEHOLDER: not built yet
export default {
  id: 'garden-station',
  title: 'Garden Station',
  subtitle: 'Rivers and woods curving right over your head, inside a turning world',
  swatch: ['#2a5a48', '#a8d8f0'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
