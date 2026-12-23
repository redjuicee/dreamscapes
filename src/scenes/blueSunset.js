// PLACEHOLDER: not built yet
export default {
  id: 'blue-sunset',
  title: 'Blue Sunset',
  subtitle: 'A small rover watching the sun go down blue over a red desert',
  swatch: ['#a85a3a', '#7ab0e0'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
