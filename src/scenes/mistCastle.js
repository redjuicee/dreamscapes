// PLACEHOLDER: not built yet
export default {
  id: 'mist-castle',
  title: 'Mist Castle',
  subtitle: 'A castle on its crag, with the morning mist still in the valley',
  swatch: ['#5a6a8a', '#f0c8a8'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
