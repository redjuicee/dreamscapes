// PLACEHOLDER: not built yet
export default {
  id: 'star-dome',
  title: 'Star Dome',
  subtitle: 'A great brass telescope waiting under an open dome of stars',
  swatch: ['#141c3a', '#c89a58'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
