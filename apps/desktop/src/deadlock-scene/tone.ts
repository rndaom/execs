/** How much brighter the game shows its light than it stores it. */
export const EXPOSURE = 2.8 * 2 ** 0.8992;

/** The game's curve from light to what a screen shows, with the numbers its maps use. */
export const TONE = /* glsl */ `
vec3 curve(vec3 x) {
  return (x * (0.3538 * x + 0.0823626)) / (x * (0.3538 * x + 0.3258) + 0.5446715);
}
vec3 toScreen(vec3 light) {
  vec3 shown = curve(max(light, 0.0)) / curve(vec3(15.9956));
  return pow(clamp(shown, 0.0, 1.0), vec3(1.0 / 2.2));
}`;
