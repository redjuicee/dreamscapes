// PLACEHOLDER: not built yet
export default {
  id: 'koi-pond',
  title: 'Koi Pond',
  subtitle: 'Koi gliding under lily pads, seen from just above the water',
  swatch: ['#17433f', '#f0683a'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
