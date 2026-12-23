// PLACEHOLDER: Inside the Cello
export default {
  id: 'inside-the-cello',
  title: 'Inside the Cello',
  subtitle: 'Inside the Cello',
  swatch: ['#888888', '#cccccc'],
  seed: 2,
  build() {
    return { post: { exposure: 1 }, cameraAt(t, pos, target) { pos.set(0, 2, 10); target.set(0, 2, 0); } };
  },
};
