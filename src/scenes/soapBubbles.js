// PLACEHOLDER: Soap Bubbles
export default {
  id: 'soap-bubbles',
  title: 'Soap Bubbles',
  subtitle: 'Soap Bubbles',
  swatch: ['#888888', '#cccccc'],
  seed: 2,
  build() {
    return { post: { exposure: 1 }, cameraAt(t, pos, target) { pos.set(0, 2, 10); target.set(0, 2, 0); } };
  },
};
