// PLACEHOLDER: not built yet
export default {
  id: 'lamp-bazaar',
  title: 'Lamp Bazaar',
  subtitle: 'A covered market hung with hundreds of coloured glass lamps',
  swatch: ['#5a1f28', '#f0a840'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
