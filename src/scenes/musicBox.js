// PLACEHOLDER: not built yet
export default {
  id: 'music-box',
  title: 'Music Box',
  subtitle: 'Brass pins and steel teeth, playing slowly in the lamplight',
  swatch: ['#4a2a1c', '#e0b060'],
  seed: 2,
  build() {
    return { post: {}, cameraAt(t, pos, target) { pos.set(0, 2, 0); target.set(0, 3, -10); } };
  },
};
